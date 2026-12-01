#![cfg(target_os = "windows")]

use std::ffi::c_void;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use windows::core::{implement, BOOL, Error, GUID, HRESULT, IUnknown, Interface, Ref, Result};
use windows::Data::Pdf::{PdfDocument, PdfPageRenderOptions};
use windows::Graphics::Imaging::BitmapEncoder;
use windows::Storage::Streams::{DataReader, DataWriter, InMemoryRandomAccessStream};
use windows::UI::Color;
use windows::Win32::Foundation::{
    CLASS_E_CLASSNOTAVAILABLE, E_FAIL, E_INVALIDARG, E_NOINTERFACE, E_POINTER, HMODULE,
    RPC_E_CHANGED_MODE, S_FALSE, S_OK,
};
use windows::Win32::Graphics::Gdi::{
    CreateDIBSection, DeleteObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP,
};
use windows::Win32::System::Com::{IClassFactory, IClassFactory_Impl, IStream};
use windows::Win32::System::LibraryLoader::DisableThreadLibraryCalls;
use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};
use windows::Win32::UI::Shell::PropertiesSystem::{
    IInitializeWithStream, IInitializeWithStream_Impl,
};
use windows::Win32::UI::Shell::{IThumbnailProvider, IThumbnailProvider_Impl, WTSAT_RGB, WTS_ALPHATYPE};

/// {B7D4E8F1-5A3C-4C2B-9E1D-8A4F2C6E7B91}
pub const CLSID_SHIBAPDF_THUMBNAIL_PROVIDER: GUID =
    GUID::from_u128(0xB7D4E8F1_5A3C_4C2B_9E1D_8A4F2C6E7B91);

const MAX_PDF_BYTES: usize = 64 * 1024 * 1024;
const DLL_PROCESS_ATTACH: u32 = 1;

static MODULE_REF_COUNT: AtomicUsize = AtomicUsize::new(0);

struct RoInitGuard {
    should_uninit: bool,
}

impl RoInitGuard {
    fn acquire() -> Result<Self> {
        let hr = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
        match hr {
            Ok(()) => Ok(Self { should_uninit: true }),
            Err(err) if err.code() == RPC_E_CHANGED_MODE => Ok(Self { should_uninit: false }),
            Err(err) => Err(err),
        }
    }
}

impl Drop for RoInitGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            unsafe { RoUninitialize() };
        }
    }
}

#[implement(IInitializeWithStream, IThumbnailProvider)]
pub struct PdfThumbnailProvider {
    pdf_bytes: Mutex<Option<Vec<u8>>>,
}

impl PdfThumbnailProvider {
    fn new() -> Self {
        MODULE_REF_COUNT.fetch_add(1, Ordering::Relaxed);
        Self {
            pdf_bytes: Mutex::new(None),
        }
    }
}

impl Drop for PdfThumbnailProvider {
    fn drop(&mut self) {
        MODULE_REF_COUNT.fetch_sub(1, Ordering::Relaxed);
    }
}

impl IInitializeWithStream_Impl for PdfThumbnailProvider_Impl {
    fn Initialize(&self, pstream: Ref<'_, IStream>, _grfmode: u32) -> Result<()> {
        let stream = pstream.ok()?;
        let mut bytes = Vec::with_capacity(64 * 1024);
        let mut buf = [0u8; 64 * 1024];

        loop {
            let mut bytes_read = 0u32;
            let hr = unsafe {
                stream.Read(
                    buf.as_mut_ptr() as *mut c_void,
                    buf.len() as u32,
                    Some(&mut bytes_read),
                )
            };
            if hr.is_err() {
                return Err(Error::from(hr));
            }
            if bytes_read == 0 {
                break;
            }
            let n = bytes_read as usize;
            if bytes.len().saturating_add(n) > MAX_PDF_BYTES {
                return Err(Error::from(E_FAIL));
            }
            bytes.extend_from_slice(&buf[..n]);
            if hr == S_FALSE {
                break;
            }
        }

        if bytes.is_empty() {
            return Err(Error::from(E_FAIL));
        }

        let mut guard = self
            .pdf_bytes
            .lock()
            .map_err(|_| Error::from(E_FAIL))?;
        *guard = Some(bytes);
        Ok(())
    }
}

impl IThumbnailProvider_Impl for PdfThumbnailProvider_Impl {
    fn GetThumbnail(
        &self,
        cx: u32,
        phbmp: *mut HBITMAP,
        pdwalpha: *mut WTS_ALPHATYPE,
    ) -> Result<()> {
        if phbmp.is_null() || pdwalpha.is_null() {
            return Err(Error::from(E_POINTER));
        }
        unsafe {
            *phbmp = HBITMAP::default();
            *pdwalpha = WTSAT_RGB;
        }

        let bytes = {
            let guard = self
                .pdf_bytes
                .lock()
                .map_err(|_| Error::from(E_FAIL))?;
            guard.as_ref().cloned().ok_or_else(|| Error::from(E_FAIL))?
        };

        let clamped_cx = cx.clamp(16, 1024);
        // Execute WinRT PDF rendering on a fresh MTA worker thread to avoid STA deadlocks when dllhost invokes GetThumbnail on an STA thread.
        let handle = std::thread::spawn(move || {
            let hbmp = render_pdf_bytes_to_hbitmap(&bytes, clamped_cx)?;
            Ok::<isize, Error>(hbmp.0 as isize)
        });
        let raw_hbmp = handle.join().map_err(|_| Error::from(E_FAIL))??;
        unsafe {
            *phbmp = HBITMAP(raw_hbmp as *mut c_void);
            *pdwalpha = WTSAT_RGB;
        }
        Ok(())
    }
}

/// Renders page 0 of `pdf_bytes` into a 32bpp top-down RGB `HBITMAP` sized up to `cx` on its longest edge.
pub fn render_pdf_bytes_to_hbitmap(pdf_bytes: &[u8], cx: u32) -> Result<HBITMAP> {
    if pdf_bytes.is_empty() {
        return Err(Error::from(E_INVALIDARG));
    }
    let _ro = RoInitGuard::acquire()?;
    let target_cx = cx.clamp(16, 1024);

    let input_stream = InMemoryRandomAccessStream::new()?;
    {
        let out_stream = input_stream.GetOutputStreamAt(0)?;
        let writer = DataWriter::CreateDataWriter(&out_stream)?;
        writer.WriteBytes(pdf_bytes)?;
        writer.StoreAsync()?.join()?;
        writer.FlushAsync()?.join()?;
        writer.DetachStream()?;
    }
    input_stream.Seek(0)?;

    let pdf_doc = PdfDocument::LoadFromStreamAsync(&input_stream)?.join()?;
    if pdf_doc.PageCount()? == 0 {
        return Err(Error::from(E_FAIL));
    }

    let page = pdf_doc.GetPage(0)?;
    let size = page.Size()?;
    let page_w = if size.Width > 0.0 { size.Width } else { 595.0 };
    let page_h = if size.Height > 0.0 { size.Height } else { 842.0 };
    let scale = (target_cx as f32) / page_w.max(page_h).max(1.0);
    let dst_w = (page_w * scale).round().clamp(1.0, target_cx as f32) as u32;
    let dst_h = (page_h * scale).round().clamp(1.0, target_cx as f32) as u32;

    let options = PdfPageRenderOptions::new()?;
    options.SetDestinationWidth(dst_w)?;
    options.SetDestinationHeight(dst_h)?;
    options.SetBackgroundColor(Color {
        A: 255,
        R: 255,
        G: 255,
        B: 255,
    })?;
    options.SetBitmapEncoderId(BitmapEncoder::BmpEncoderId()?)?;

    let render_stream = InMemoryRandomAccessStream::new()?;
    page.RenderWithOptionsToStreamAsync(&render_stream, &options)?
        .join()?;

    let stream_size = render_stream.Size()?;
    if stream_size < 54 || stream_size > 64 * 1024 * 1024 {
        return Err(Error::from(E_FAIL));
    }
    let len = stream_size as usize;
    render_stream.Seek(0)?;
    let in_stream = render_stream.GetInputStreamAt(0)?;
    let reader = DataReader::CreateDataReader(&in_stream)?;
    reader.LoadAsync(len as u32)?.join()?;
    let mut bmp_bytes = vec![0u8; len];
    reader.ReadBytes(&mut bmp_bytes)?;

    bmp_bytes_to_hbitmap(&bmp_bytes)
}

/// Converts standard uncompressed 24bpp or 32bpp Windows BMP bytes into a 32bpp top-down `HBITMAP`.
pub fn bmp_bytes_to_hbitmap(bmp: &[u8]) -> Result<HBITMAP> {
    if bmp.len() < 54 || &bmp[0..2] != b"BM" {
        return Err(Error::from(E_FAIL));
    }

    let pixel_offset = u32::from_le_bytes([bmp[10], bmp[11], bmp[12], bmp[13]]) as usize;
    let header_size = u32::from_le_bytes([bmp[14], bmp[15], bmp[16], bmp[17]]) as usize;
    if header_size < 40 || bmp.len() < 14 + header_size {
        return Err(Error::from(E_FAIL));
    }

    let width = i32::from_le_bytes([bmp[18], bmp[19], bmp[20], bmp[21]]);
    let raw_height = i32::from_le_bytes([bmp[22], bmp[23], bmp[24], bmp[25]]);
    let planes = u16::from_le_bytes([bmp[26], bmp[27]]);
    let bpp = u16::from_le_bytes([bmp[28], bmp[29]]);
    let compression = u32::from_le_bytes([bmp[30], bmp[31], bmp[32], bmp[33]]);

    // BI_RGB = 0, BI_BITFIELDS = 3 (commonly emitted by WIC BMP encoder for 32bpp BGRA)
    if planes != 1 || (compression != 0 && !(compression == 3 && bpp == 32)) {
        return Err(Error::from(E_FAIL));
    }
    if width <= 0 || raw_height == 0 || (bpp != 24 && bpp != 32) {
        return Err(Error::from(E_FAIL));
    }

    let top_down = raw_height < 0;
    let height = raw_height.unsigned_abs() as usize;
    let width_u = width as usize;
    let src_bytes_per_px = (bpp / 8) as usize;
    let src_stride = (width_u * src_bytes_per_px + 3) & !3;
    let required = pixel_offset.saturating_add(src_stride.saturating_mul(height));
    if bmp.len() < required {
        return Err(Error::from(E_FAIL));
    }

    let mut bmi = BITMAPINFO::default();
    bmi.bmiHeader = BITMAPINFOHEADER {
        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: width,
        biHeight: -(height as i32), // top-down DIB
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB.0,
        ..Default::default()
    };

    let mut bits_ptr: *mut c_void = std::ptr::null_mut();
    let hbmp = unsafe {
        CreateDIBSection(None, &bmi, DIB_RGB_COLORS, &mut bits_ptr, None, 0)
    }?;
    if hbmp.is_invalid() || bits_ptr.is_null() {
        if !hbmp.is_invalid() {
            unsafe {
                let _ = DeleteObject(hbmp.into());
            }
        }
        return Err(Error::from(E_FAIL));
    }

    let dst_len = width_u * height * 4;
    let dst = unsafe { std::slice::from_raw_parts_mut(bits_ptr as *mut u8, dst_len) };

    for y in 0..height {
        let src_y = if top_down { y } else { height - 1 - y };
        let src_row = &bmp[pixel_offset + src_y * src_stride..pixel_offset + src_y * src_stride + width_u * src_bytes_per_px];
        let dst_row = &mut dst[y * width_u * 4..(y + 1) * width_u * 4];
        for x in 0..width_u {
            let s = x * src_bytes_per_px;
            let d = x * 4;
            dst_row[d] = src_row[s];
            dst_row[d + 1] = src_row[s + 1];
            dst_row[d + 2] = src_row[s + 2];
            dst_row[d + 3] = 0xFF;
        }
    }

    Ok(hbmp)
}

#[implement(IClassFactory)]
struct ClassFactory;

impl ClassFactory {
    fn new() -> Self {
        MODULE_REF_COUNT.fetch_add(1, Ordering::Relaxed);
        Self
    }
}

impl Drop for ClassFactory {
    fn drop(&mut self) {
        MODULE_REF_COUNT.fetch_sub(1, Ordering::Relaxed);
    }
}

impl IClassFactory_Impl for ClassFactory_Impl {
    fn CreateInstance(
        &self,
        punkouter: Ref<'_, IUnknown>,
        riid: *const GUID,
        ppvobject: *mut *mut c_void,
    ) -> Result<()> {
        if ppvobject.is_null() || riid.is_null() {
            return Err(Error::from(E_POINTER));
        }
        unsafe {
            *ppvobject = std::ptr::null_mut();
        }
        if !punkouter.is_null() {
            return Err(Error::from(E_NOINTERFACE));
        }
        let provider: IUnknown = PdfThumbnailProvider::new().into();
        let hr = unsafe { provider.query(&*riid, ppvobject) };
        if hr.is_ok() {
            Ok(())
        } else {
            Err(Error::from(hr))
        }
    }

    fn LockServer(&self, flock: BOOL) -> Result<()> {
        if flock.as_bool() {
            MODULE_REF_COUNT.fetch_add(1, Ordering::Relaxed);
        } else {
            MODULE_REF_COUNT.fetch_sub(1, Ordering::Relaxed);
        }
        Ok(())
    }
}

#[no_mangle]
pub unsafe extern "system" fn DllGetClassObject(
    rclsid: *const GUID,
    riid: *const GUID,
    ppv: *mut *mut c_void,
) -> HRESULT {
    if ppv.is_null() || rclsid.is_null() || riid.is_null() {
        return E_POINTER;
    }
    *ppv = std::ptr::null_mut();
    if *rclsid != CLSID_SHIBAPDF_THUMBNAIL_PROVIDER {
        return CLASS_E_CLASSNOTAVAILABLE;
    }
    let factory: IClassFactory = ClassFactory::new().into();
    factory.query(&*riid, ppv)
}

#[no_mangle]
pub extern "system" fn DllCanUnloadNow() -> HRESULT {
    if MODULE_REF_COUNT.load(Ordering::Relaxed) == 0 {
        S_OK
    } else {
        S_FALSE
    }
}

#[no_mangle]
pub unsafe extern "system" fn DllMain(
    hinst: HMODULE,
    fdw_reason: u32,
    _lpv_reserved: *mut c_void,
) -> BOOL {
    if fdw_reason == DLL_PROCESS_ATTACH {
        let _ = DisableThreadLibraryCalls(hinst);
    }
    BOOL::from(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Graphics::Gdi::{GetObjectW, BITMAP};

    #[test]
    fn converts_24bpp_bmp_to_hbitmap() {
        // 2x2 24bpp bottom-up BMP (row stride = 8 bytes: 2*3 + 2 pad)
        let mut bmp = Vec::new();
        let file_size: u32 = 54 + 16;
        bmp.extend_from_slice(b"BM");
        bmp.extend_from_slice(&file_size.to_le_bytes());
        bmp.extend_from_slice(&0u32.to_le_bytes());
        bmp.extend_from_slice(&54u32.to_le_bytes());
        // BITMAPINFOHEADER
        bmp.extend_from_slice(&40u32.to_le_bytes());
        bmp.extend_from_slice(&2i32.to_le_bytes());
        bmp.extend_from_slice(&2i32.to_le_bytes());
        bmp.extend_from_slice(&1u16.to_le_bytes());
        bmp.extend_from_slice(&24u16.to_le_bytes());
        bmp.extend_from_slice(&0u32.to_le_bytes());
        bmp.extend_from_slice(&16u32.to_le_bytes());
        bmp.extend_from_slice(&0i32.to_le_bytes());
        bmp.extend_from_slice(&0i32.to_le_bytes());
        bmp.extend_from_slice(&0u32.to_le_bytes());
        bmp.extend_from_slice(&0u32.to_le_bytes());
        // Row 0 (bottom) + Row 1 (top)
        bmp.extend_from_slice(&[10, 20, 30, 40, 50, 60, 0, 0]);
        bmp.extend_from_slice(&[70, 80, 90, 100, 110, 120, 0, 0]);

        let hbmp = bmp_bytes_to_hbitmap(&bmp).expect("BMP conversion should succeed");
        assert!(!hbmp.is_invalid());
        let mut bm = BITMAP::default();
        let got = unsafe {
            GetObjectW(
                hbmp.into(),
                std::mem::size_of::<BITMAP>() as i32,
                Some(&mut bm as *mut _ as *mut c_void),
            )
        };
        assert!(got > 0);
        assert_eq!(bm.bmWidth, 2);
        assert_eq!(bm.bmHeight, 2);
        assert_eq!(bm.bmBitsPixel, 32);
        unsafe {
            let _ = DeleteObject(hbmp.into());
        }
    }

    #[test]
    fn renders_minimal_pdf_via_winrt_to_hbitmap() {
        let mut pdf = Vec::new();
        pdf.extend_from_slice(b"%PDF-1.4\n");
        let o1 = pdf.len();
        pdf.extend_from_slice(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
        let o2 = pdf.len();
        pdf.extend_from_slice(b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
        let o3 = pdf.len();
        pdf.extend_from_slice(
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] >>\nendobj\n",
        );
        let xref = pdf.len();
        pdf.extend_from_slice(
            format!(
                "xref\n0 4\n0000000000 65535 f \n{:010} 00000 n \n{:010} 00000 n \n{:010} 00000 n \ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
                o1, o2, o3, xref
            )
            .as_bytes(),
        );

        let hbmp = render_pdf_bytes_to_hbitmap(&pdf, 128).expect("WinRT PdfDocument render should succeed");
        assert!(!hbmp.is_invalid());
        let mut bm = BITMAP::default();
        let got = unsafe {
            GetObjectW(
                hbmp.into(),
                std::mem::size_of::<BITMAP>() as i32,
                Some(&mut bm as *mut _ as *mut c_void),
            )
        };
        assert!(got > 0);
        assert_eq!(bm.bmHeight, 128);
        assert!(bm.bmWidth > 60 && bm.bmWidth < 110);
        unsafe {
            let _ = DeleteObject(hbmp.into());
        }
    }
}

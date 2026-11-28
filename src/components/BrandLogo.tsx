import React from "react";

interface BrandLogoProps {
  size?: number;
  className?: string;
}

export function BrandLogo({ size = 22, className }: BrandLogoProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      width={size}
      height={size}
      fill="none"
      className={className}
      aria-hidden="true"
      style={{ flexShrink: 0, display: "block" }}
    >
      <rect x="16" y="16" width="480" height="480" rx="112" fill="#181817" />
      <path
        d="M156 96 H300 L376 172 V396 C376 409.255 365.255 420 352 420 H156 C142.745 420 132 409.255 132 396 V120 C132 106.745 142.745 96 156 96 Z"
        fill="#FAFAF9"
      />
      <path d="M300 96 V154 C300 163.941 308.059 172 318 172 H376 L300 96 Z" fill="#D4D4D0" />
      <rect x="172" y="182" width="112" height="14" rx="7" fill="#181817" fillOpacity="0.16" />
      <rect x="172" y="216" width="164" height="14" rx="7" fill="#181817" fillOpacity="0.12" />
      <rect x="104" y="268" width="248" height="96" rx="22" fill="#E03E3E" />
      <path
        d="M144 342 V290 H168 C181 290 189 297.5 189 308.5 C189 319.5 181 327 168 327 H157 V342 H144 Z M157 301 V316 H167 C172.5 316 176 313 176 308.5 C176 304 172.5 301 167 301 H157 Z"
        fill="#FFFFFF"
      />
      <path
        d="M204 342 V290 H226 C243 290 254 300.5 254 316 C254 331.5 243 342 226 342 H204 Z M217 301 V331 H225.5 C235 331 241 325 241 316 C241 307 235 301 225.5 301 H217 Z"
        fill="#FFFFFF"
      />
      <path d="M269 342 V290 H309 V301 H282 V312 H305 V323 H282 V342 H269 Z" fill="#FFFFFF" />
    </svg>
  );
}

import React from "react";
import logoUrl from "@/assets/logo.png";

interface BrandLogoProps {
  size?: number;
  className?: string;
}

export function BrandLogo({ size = 22, className }: BrandLogoProps) {
  return (
    <img
      src={logoUrl}
      alt=""
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      draggable={false}
      style={{ flexShrink: 0, display: "block", objectFit: "contain" }}
    />
  );
}

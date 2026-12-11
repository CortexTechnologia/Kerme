import React from 'react';

/**
 * Logo oficial unificada do Kerme — idêntica ao favicon.svg e aos ícones PWA (192x192 e 512x512).
 */
export default function KermeLogo({ className = 'h-10 w-10' }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 100 100"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect width="100" height="100" rx="26" fill="#9FE870" />
      <path
        d="M31 26V74M67 26L42 50L70 74"
        stroke="#163300"
        strokeWidth="14"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

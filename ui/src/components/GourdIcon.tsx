import { useId } from 'react';

interface GourdIconProps {
  className?: string;
}

/**
 * Xiaohulu 2.0 Brand Emblem — ② 晨光琉璃 (Liquid Glass Gourd)
 */
export function GourdIcon({ className = 'w-5 h-5' }: GourdIconProps) {
  const uid = useId().replace(/:/g, '');
  const gradBody = `gourd-body-${uid}`;
  const gradSpec = `gourd-spec-${uid}`;

  return (
    <svg viewBox="0 0 48 48" fill="none" className={className} aria-label="小葫芦">
      <defs>
        <linearGradient id={gradBody} x1="10" y1="8" x2="38" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffd580" />
          <stop offset="46%" stopColor="#f28c52" />
          <stop offset="100%" stopColor="#5d6be8" />
        </linearGradient>
        <linearGradient id={gradSpec} x1="14" y1="10" x2="28" y2="34" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.88" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0.06" />
        </linearGradient>
      </defs>
      <path
        d="M24 9C19.4 9 16.2 12.1 16.2 15.9C16.2 18.6 17.9 20.5 19.8 21.7C14 23.9 10.2 28.8 10.2 34.4C10.2 40.9 16.1 44.6 24 44.6C31.9 44.6 37.8 40.9 37.8 34.4C37.8 28.8 34 23.9 28.2 21.7C30.1 20.5 31.8 18.6 31.8 15.9C31.8 12.1 28.6 9 24 9Z"
        fill={`url(#${gradBody})`}
      />
      <path
        d="M18.6 14.5C18.6 12.7 20.6 11.4 23.2 11.4"
        stroke={`url(#${gradSpec})`}
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <path
        d="M14.7 33.8C14.7 29.8 17.1 26.8 20.2 25.5"
        stroke="#ffffff"
        strokeOpacity="0.72"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <circle cx="24" cy="5.5" r="2.2" fill="#ffd580" />
    </svg>
  );
}

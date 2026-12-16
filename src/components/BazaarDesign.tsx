import { Package } from 'lucide-react';

export const yen = (value: number) => '¥' + value.toLocaleString('ja-JP');

export function BazaarMark() {
  return (
    <img
      src={import.meta.env.BASE_URL + 'crest.png'}
      alt="鳥取西高校 校章"
      width={48}
      height={48}
      className="shrink-0"
    />
  );
}

export function ProductPhoto({ item }: { item: { productCode?: string; imageDataUrl?: string } }) {
  return (
    <span className="pos-photo">
      {item.imageDataUrl ? (
        <img src={item.imageDataUrl} alt="" loading="lazy" />
      ) : (
        <Package aria-hidden />
      )}
    </span>
  );
}

export function Hills() {
  return (
    <svg className="pos-hills" aria-hidden viewBox="0 0 550 296">
      <circle cx="395" cy="123" r="80" fill="#ffbf65" />
      <path fill="#80b899" d="M0 90Q118 36 274 143T550 90V300H0" />
      <path fill="#b3d996" d="M0 153Q92 212 300 130T550 173V300H0" />
      <path fill="#388767" d="M0 130Q93 100 280 189T550 166V300H0" />
      <path fill="#1d624f" d="M0 202Q80 142 257 217T550 155V300H0" />
      <g fill="none" stroke="#f6e6b5" strokeWidth="3" opacity=".65">
        {Array.from({ length: 7 }, (_, i) => (
          <path key={i} d={`M${12 + i * 42} 300Q${50 + i * 25} 228 195 190`} />
        ))}
      </g>
      <g fill="#093f34">
        {[0, 1, 2, 3, 4].map((j) => (
          <path
            key={j}
            transform={`translate(${355 + j * 53} 300) rotate(${j * 12 - 26})`}
            d="M0 0Q-56 -56 -24 -107Q5 -80 0 0M0 0Q-4 -66 44 -82Q56 -39 0 0"
          />
        ))}
      </g>
      <path
        fill="none"
        stroke="#fff8dc"
        strokeWidth="4"
        strokeLinecap="round"
        d="M170 28q14 0 21 12q6 -14 20 -16M225 55q10 0 15 8q6 -11 16 -12"
      />
    </svg>
  );
}

import type { CertificationBadgeId } from '../types';
import { getBadgeDef, getCountryPreset } from '../data/presets';

export function CountryTag({
  countryCode,
  countryName,
  region,
  size = 'sm',
}: {
  countryCode: string;
  countryName: string;
  region?: string;
  size?: 'xs' | 'sm' | 'lg';
}) {
  const preset = getCountryPreset(countryCode, countryName);
  const sizeClass =
    size === 'lg'
      ? 'px-3 py-1.5 text-sm gap-2'
      : size === 'xs'
      ? 'px-1.5 py-0.5 text-[11px] gap-1'
      : 'px-2.5 py-1 text-xs gap-1.5';

  return (
    <span
      className={`inline-flex items-center rounded-md border border-slate-300 bg-slate-50 font-bold text-slate-800 ${sizeClass}`}
    >
      <span className={size === 'lg' ? 'text-base leading-none' : 'text-xs leading-none'}>
        {preset.flag}
      </span>
      <span>{countryName || preset.name}</span>
      {region && (
        <span className="text-[0.85em] font-medium text-slate-500">／{region}</span>
      )}
    </span>
  );
}

export function CertificationBadgeList({
  badges,
  compact = false,
}: {
  badges: CertificationBadgeId[];
  compact?: boolean;
}) {
  if (!badges || badges.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {badges.map((id) => {
        const def = getBadgeDef(id);
        if (!def) return null;
        return (
          <span
            key={id}
            className={`inline-flex items-center gap-1 rounded-md border font-bold ${
              def.bgClass
            } ${def.textClass} ${def.borderClass} ${
              compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
            }`}
          >
            <span>{def.symbol}</span>
            <span>{compact ? def.shortLabel : def.label}</span>
          </span>
        );
      })}
    </div>
  );
}

import { useEffect, useRef } from 'react';
import JsBarcode from 'jsbarcode';
import { isValidJan, normalizeJan } from '../utils/jan';

interface JanBarcodeSvgProps {
  jan: string;
  height?: number;
  width?: number;
  fontSize?: number;
  className?: string;
}

export function JanBarcodeSvg({
  jan,
  height = 54,
  width = 1.8,
  fontSize = 13,
  className = '',
}: JanBarcodeSvgProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const clean = normalizeJan(jan);
    if (!clean) return;

    const format =
      clean.length === 13 && isValidJan(clean)
        ? 'EAN13'
        : clean.length === 8 && isValidJan(clean)
        ? 'EAN8'
        : 'CODE128';

    try {
      JsBarcode(el, clean, {
        format,
        width,
        height,
        fontSize,
        margin: 8,
        background: '#ffffff',
        lineColor: '#1a1a1a',
        displayValue: true,
      });
    } catch {
      try {
        JsBarcode(el, clean, {
          format: 'CODE128',
          width,
          height,
          fontSize,
          margin: 8,
          background: '#ffffff',
          lineColor: '#1a1a1a',
          displayValue: true,
        });
      } catch {
        // ignore invalid input
      }
    }
  }, [jan, height, width, fontSize]);

  return <svg ref={svgRef} className={className} />;
}

import { useEffect, useRef, useState } from 'react';
import { RefreshCcw, RefreshCw, type LucideProps } from 'lucide-react';

interface RefreshIconProps extends LucideProps {
  spinning?: boolean;
  counterClockwise?: boolean;
}

export default function RefreshIcon({
  spinning = false,
  counterClockwise = false,
  className,
  ...props
}: RefreshIconProps) {
  const [clicked, setClicked] = useState(false);
  const timeoutRef = useRef<number | null>(null);
  const iconRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    // Observe activation of the entire button, including padding and keyboard clicks.
    const button = iconRef.current?.closest('button');
    if (!button) return;
    const animate = () => {
      if (button.disabled) return;
      if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
      setClicked(true);
      timeoutRef.current = window.setTimeout(() => {
        setClicked(false);
        timeoutRef.current = null;
      }, 1000);
    };
    button.addEventListener('click', animate, true);
    return () => {
      button.removeEventListener('click', animate, true);
      if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
    };
  }, []);

  const Icon = counterClockwise ? RefreshCcw : RefreshCw;
  const classes = [
    'refresh-icon',
    spinning || clicked ? 'refresh-icon--spinning' : '',
    counterClockwise ? 'refresh-icon--reverse' : '',
    className || '',
  ].filter(Boolean).join(' ');

  return <Icon {...props} ref={iconRef} className={classes} />;
}

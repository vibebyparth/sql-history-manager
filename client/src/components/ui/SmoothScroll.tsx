import { forwardRef, useEffect, useImperativeHandle, useRef, type ReactNode, type UIEvent } from 'react';

interface SmoothScrollProps {
  children: ReactNode;
  className?: string;
  onScroll?: (e: UIEvent<HTMLDivElement>) => void;
  lerp?: number;
  showProgress?: boolean;
}

/**
 * Native scroll container with optional zero-rerender DOM progress bar.
 */
const SmoothScroll = forwardRef<HTMLDivElement, SmoothScrollProps>(
  ({ children, className = '', onScroll, showProgress = false }, forwardedRef) => {
    const wrapperRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const progressBarRef = useRef<HTMLDivElement>(null);

    useImperativeHandle(forwardedRef, () => wrapperRef.current as HTMLDivElement);

    useEffect(() => {
      if (!showProgress) return;
      const wrapper = wrapperRef.current;
      const content = contentRef.current;
      if (!wrapper || !content) return;

      let raf = 0;
      const syncProgress = () => {
        raf = 0;
        if (!progressBarRef.current) return;
        const max = wrapper.scrollHeight - wrapper.clientHeight;
        const p = max > 0 ? Math.min(1, Math.max(0, wrapper.scrollTop / max)) : 0;
        progressBarRef.current.style.transform = `scaleX(${p})`;
      };

      const scheduleSync = () => {
        if (!raf) raf = requestAnimationFrame(syncProgress);
      };

      wrapper.addEventListener('scroll', scheduleSync, { passive: true });
      const ro = new ResizeObserver(scheduleSync);
      ro.observe(wrapper);
      ro.observe(content);

      return () => {
        wrapper.removeEventListener('scroll', scheduleSync);
        ro.disconnect();
        if (raf) cancelAnimationFrame(raf);
      };
    }, [showProgress]);

    return (
      <div ref={wrapperRef} className={`lenis-wrapper ${className}`} onScroll={onScroll}>
        {showProgress && (
          <div className="lenis-progress-track" aria-hidden="true">
            <div ref={progressBarRef} className="lenis-progress-bar" style={{ transform: 'scaleX(0)' }} />
          </div>
        )}
        <div ref={contentRef} className="lenis-content">
          {children}
        </div>
      </div>
    );
  }
);

SmoothScroll.displayName = 'SmoothScroll';
export default SmoothScroll;

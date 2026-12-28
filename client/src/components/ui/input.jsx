import * as React from 'react';
import { cn } from '@/lib/utils';

const Input = React.forwardRef(({ className, type, ...props }, ref) => {
  return (
    <input
      type={type}
      className={cn(
        'flex h-10 w-full rounded-lg border border-[#9DB0AD]/25 bg-[#07100F] px-3 py-1.5 text-base font-mono text-[#F1F5F4] transition-colors placeholder:text-[#9DB0AD]/50 focus-visible:outline-none focus-visible:border-[#3EE6B5] focus-visible:ring-1 focus-visible:ring-[#3EE6B5] disabled:cursor-not-allowed disabled:opacity-50',
        className
      )}
      ref={ref}
      {...props}
    />
  );
});
Input.displayName = 'Input';

export { Input };

import * as React from 'react';
import { cva } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center rounded-md border px-2.5 py-0.5 text-xs font-medium font-mono tracking-tight transition-colors',
  {
    variants: {
      variant: {
        default: 'border-[#3EE6B5]/35 bg-[#3EE6B5]/12 text-[#3EE6B5]',
        secondary: 'border-[#9DB0AD]/25 bg-[#132422] text-[#F1F5F4]',
        outline: 'border-[#9DB0AD]/30 text-[#9DB0AD] bg-transparent',
        destructive: 'border-[#FF5C6C]/45 bg-[#FF5C6C]/14 text-[#FF5C6C]',
      },
    },
    defaultVariants: {
      variant: 'secondary',
    },
  }
);

function Badge({ className, variant, ...props }) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };

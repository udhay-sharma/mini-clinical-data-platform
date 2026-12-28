import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-base font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3EE6B5] focus-visible:ring-offset-2 focus-visible:ring-offset-[#07100F] disabled:pointer-events-none disabled:opacity-45 cursor-pointer',
  {
    variants: {
      variant: {
        default: 'bg-[#3EE6B5] text-[#051613] hover:bg-[#5CF0C5] font-semibold',
        outline:
          'border border-[#9DB0AD]/30 bg-[#0E1A19] text-[#F1F5F4] hover:border-[#3EE6B5]/65 hover:text-[#3EE6B5]',
        secondary:
          'border border-[#9DB0AD]/20 bg-[#132422] text-[#F1F5F4] hover:border-[#3EE6B5]/45',
        ghost: 'text-[#9DB0AD] hover:text-[#F1F5F4] hover:bg-[#132422]',
        destructive:
          'border border-[#FF5C6C]/45 bg-[#FF5C6C]/15 text-[#FF5C6C] hover:bg-[#FF5C6C]/25',
      },
      size: {
        default: 'h-10 px-4 py-2',
        sm: 'h-9 rounded-md px-3.5 text-sm',
        lg: 'h-12 rounded-lg px-6 text-base',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
);

const Button = React.forwardRef(({ className, variant, size, asChild = false, ...props }, ref) => {
  const Comp = asChild ? Slot : 'button';
  return <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />;
});
Button.displayName = 'Button';

export { Button, buttonVariants };

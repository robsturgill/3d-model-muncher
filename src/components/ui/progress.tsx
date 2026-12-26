"use client"

import * as React from "react"
import * as ProgressPrimitive from "@radix-ui/react-progress"

import { cn } from "./utils"

const Progress = React.forwardRef<
  React.ElementRef<typeof ProgressPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof ProgressPrimitive.Root>
>(({ className, value, ...props }, ref) => {
  const isIndeterminate = value === null || value === undefined;
  const max = props.max ?? 100;
  return (
    <ProgressPrimitive.Root
      ref={ref}
      // Radix rejects a value outside the range and would report it as unknown
      value={isIndeterminate ? value : Math.min(max, Math.max(0, value))}
      className={cn(
        "relative h-2 w-full overflow-hidden rounded-full bg-primary/20",
        className
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        className="h-full bg-primary transition-all"
        style={
          isIndeterminate
            ? { width: '40%', animation: 'progress-indeterminate 1.4s ease-in-out infinite' }
            : { width: '100%', transform: `translateX(-${100 - (value || 0)}%)` }
        }
      />
    </ProgressPrimitive.Root>
  );
})
Progress.displayName = ProgressPrimitive.Root.displayName

export { Progress }
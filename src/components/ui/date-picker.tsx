"use client";

import * as React from "react";
import { format } from "date-fns";
import { Calendar as CalendarIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Calendar, CalendarProps } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

interface DatePickerProps {
  date?: Date;
  onDateChange?: (date: Date | undefined) => void;
  placeholder?: string;
  className?: string;
  disabled?: CalendarProps["disabled"];
}

export function DatePicker({ date, onDateChange, placeholder = "Pick a date", className, disabled }: DatePickerProps) {
  const [open, setOpen] = React.useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant={"outline"}
          className={cn("w-[280px] justify-start text-left font-normal", !date && "text-muted-foreground", className)}>
          <CalendarIcon className="mr-2 h-4 w-4" />
          {date ? format(date, "MMM d, yyyy") : <span>{placeholder}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0">
        <Calendar
          mode="single"
          selected={date}
          defaultMonth={date}
          disabled={disabled}
          onSelect={(d) => {
            onDateChange?.(d);
            if (d) setOpen(false);
          }}
          initialFocus
        />
      </PopoverContent>
    </Popover>
  );
}

interface DateRangePickerProps {
  startDate?: Date;
  endDate?: Date;
  onStartDateChange?: (date: Date | undefined) => void;
  onEndDateChange?: (date: Date | undefined) => void;
  className?: string;
}

export function DateRangePicker({
  startDate,
  endDate,
  onStartDateChange,
  onEndDateChange,
  className
}: DateRangePickerProps) {
  // Only future days are blocked. Picking a start after the end (or an end before
  // the start) clears the other date so the user just picks it again.
  const handleStart = (d: Date | undefined) => {
    onStartDateChange?.(d);
    if (d && endDate && d > endDate) onEndDateChange?.(undefined);
  };
  const handleEnd = (d: Date | undefined) => {
    onEndDateChange?.(d);
    if (d && startDate && d < startDate) onStartDateChange?.(undefined);
  };

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="flex items-center gap-2">
        <span className="text-sm text-gray-600 min-w-[40px]">From:</span>
        <DatePicker
          date={startDate}
          onDateChange={handleStart}
          placeholder="Start date"
          className="w-[140px]"
          disabled={{ after: new Date() }}
        />
      </div>
      <div className="flex items-center gap-2">
        <span className="text-sm text-gray-600 min-w-[40px]">To:</span>
        <DatePicker
          date={endDate}
          onDateChange={handleEnd}
          placeholder="End date"
          className="w-[140px]"
          disabled={{ after: new Date() }}
        />
      </div>
    </div>
  );
}

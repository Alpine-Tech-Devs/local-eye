import { Library } from "lucide-react";

interface LibraryFocusNoteProps {
  className?: string;
}

export function LibraryFocusNote({ className = "" }: LibraryFocusNoteProps) {
  return (
    <p
      className={`flex items-start gap-2 text-sm leading-6 text-slate-600 ${className}`}
    >
      <Library
        aria-hidden="true"
        className="mt-1 size-4 shrink-0 text-orange-500"
      />
      <span>
        Right now we&apos;re focused on{" "}
        <strong className="font-semibold text-slate-800">
          public library programs
        </strong>{" "}
        — storytimes, LEGO clubs, crafts, and playgroups. Museums, farms,
        rec departments, and more are coming soon.
      </span>
    </p>
  );
}

import type { ReactNode } from "react";

interface ViewHeaderProps {
  eyebrow: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}

export default function ViewHeader({ eyebrow, title, description, actions }: ViewHeaderProps) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <p className="label">{eyebrow}</p>
        <h1 className="mt-2 text-[26px] font-semibold leading-none tracking-[-0.035em] text-white">
          {title}
        </h1>
        {description && (
          <p className="mt-2.5 text-[12.5px] leading-relaxed text-white/40">{description}</p>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

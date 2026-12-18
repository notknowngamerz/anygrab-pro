import type { ComponentType, ReactNode } from "react";

interface EmptyStateProps {
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  title: string;
  description: string;
  action?: ReactNode;
}

export default function EmptyState({ icon: Icon, title, description, action }: EmptyStateProps) {
  return (
    <div className="relative flex min-h-[320px] flex-1 flex-col items-center justify-center overflow-hidden rounded-3xl border border-dashed border-white/[0.09] px-6 py-20 text-center">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-48 bg-[radial-gradient(50%_100%_at_50%_0%,rgba(99,102,241,0.14),transparent_75%)]"
      />
      <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl border border-white/[0.08] bg-white/[0.04] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
        <Icon className="h-6 w-6 text-white/25" strokeWidth={1.5} />
      </div>
      <p className="relative mt-4 text-[13.5px] font-semibold text-white/75">{title}</p>
      <p className="relative mt-1.5 max-w-xs text-[11.5px] leading-relaxed text-white/40">
        {description}
      </p>
      {action && <div className="relative mt-5">{action}</div>}
    </div>
  );
}

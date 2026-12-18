import { AnimatePresence, motion } from "framer-motion";
import { CheckCircle2, XCircle, Info, X } from "lucide-react";
import { useAppStore } from "../store/useAppStore";

const META = {
  success: {
    icon: CheckCircle2,
    rail: "bg-emerald-400",
    iconClass: "border-emerald-400/20 bg-emerald-400/10 text-emerald-300",
  },
  error: {
    icon: XCircle,
    rail: "bg-rose-400",
    iconClass: "border-rose-400/20 bg-rose-400/10 text-rose-300",
  },
  info: {
    icon: Info,
    rail: "bg-indigo-400",
    iconClass: "border-indigo-400/20 bg-indigo-400/10 text-indigo-300",
  },
} as const;

export default function ToastContainer() {
  const toasts = useAppStore((s) => s.toasts);
  const dismissToast = useAppStore((s) => s.dismissToast);

  return (
    <div className="pointer-events-none fixed bottom-5 right-5 z-[100] flex w-[21.5rem] flex-col gap-2.5">
      <AnimatePresence>
        {toasts.map((t) => {
          const meta = META[t.type];
          const Icon = meta.icon;
          return (
            <motion.div
              key={t.id}
              initial={{ opacity: 0, x: 36, scale: 0.96 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 36, scale: 0.96 }}
              transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
              className="pointer-events-auto relative flex items-start gap-3 overflow-hidden rounded-xl border border-white/[0.08] bg-[#0a0c15]/92 p-3.5 shadow-[0_24px_60px_-24px_#000] backdrop-blur-2xl"
            >
              <span className={`absolute inset-y-0 left-0 w-[3px] ${meta.rail}`} />
              <span
                className={`mt-px flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border ${meta.iconClass}`}
              >
                <Icon className="h-3.5 w-3.5" />
              </span>
              <p className="flex-1 text-[11.5px] leading-relaxed text-white/70">{t.message}</p>
              <button
                type="button"
                onClick={() => dismissToast(t.id)}
                aria-label="Dismiss notification"
                className="mt-0.5 text-white/25 transition-colors hover:text-white/80"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

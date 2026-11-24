export function LegalDocument({
  eyebrow,
  title,
  updated,
  index,
  intro,
  children,
}: {
  eyebrow: string;
  title: string;
  updated: string;
  index: string;
  intro: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-1 justify-center px-6 py-10 sm:py-12">
      <article className="w-full max-w-[760px]">
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-muted">
          {eyebrow}
        </p>
        <h1 className="mt-3 font-heading text-[clamp(34px,4vw,47px)] leading-none font-extrabold tracking-[-0.05em] text-ink">
          {title}
        </h1>
        <div className="mt-5 flex flex-wrap justify-between gap-2 border-y border-line border-t-2 border-t-ink py-2 font-mono text-[8px] uppercase tracking-[0.06em] text-ink-muted">
          <span>Last updated · {updated}</span>
          <span>Document {index}</span>
        </div>
        <div className="mt-5 max-w-[68ch] text-[15px] leading-[1.55] text-ink sm:text-[16px]">
          {intro}
        </div>
        <div className="legal-body mt-3">{children}</div>
      </article>
    </div>
  );
}

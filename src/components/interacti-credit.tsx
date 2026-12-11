import Image from "next/image";

export function InteractiCredit() {
  return (
    <a
      href="https://www.interacti.xyz/"
      aria-label="A product of Interacti"
      className="text-muted hover:text-ink inline-flex w-fit items-center gap-2 whitespace-nowrap text-sm hover:underline"
    >
      <span>A product of</span>
      <Image
        src="/brand/interacti/logo-black.svg"
        alt=""
        width={80}
        height={18}
      />
    </a>
  );
}

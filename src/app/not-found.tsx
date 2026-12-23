import Link from "next/link";

export default function NotFound() {
  return (
    <div className="py-16 text-center">
      <h1 className="text-[18px] font-bold">Матч не найден</h1>
      <p className="mt-1 text-[13px] text-mut">События хранятся восемь дней. Возможно, этот матч уже удалён.</p>
      <Link href="/" className="mt-4 inline-block font-semibold text-lime">К матчам</Link>
    </div>
  );
}

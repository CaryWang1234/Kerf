"use client";

import Link from "next/link";
import { useWorkbench } from "@/lib/workbench";

export default function BomPrintPage() {
  const bom = useWorkbench().bom;

  if (!bom) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-3 bg-kerf-bg text-kerf-fg">
        <p className="text-sm text-kerf-muted">还没有生成物料清单</p>
        <p className="text-xs text-kerf-faint">在建模页导出，或在打印步的「物料清单」卡里打开</p>
        <div className="flex gap-4">
          <Link href="/dev/print" className="kerf-mono text-xs text-kerf-accent underline">
            返回打印
          </Link>
          <Link href="/dev/model" className="kerf-mono text-xs text-kerf-muted underline">
            返回建模
          </Link>
        </div>
      </main>
    );
  }

  const printRows = bom.rows.filter((row) => row.kind === "print");
  const purchaseRows = bom.rows.filter((row) => row.kind === "purchase");

  return (
    <main className="min-h-screen bg-white text-black">
      <div className="mx-auto max-w-3xl px-8 py-10 print:px-0 print:py-0">
        <header className="flex items-baseline justify-between border-b-2 border-black pb-3">
          <h1 className="text-xl font-semibold tracking-tight">物料清单 · {bom.title}</h1>
          <span className="text-xs text-neutral-500">
            {new Date().toLocaleDateString("zh-CN")} · 共 {bom.rows.length} 行
          </span>
        </header>

        {bom.images.length > 0 ? (
          <div className="mt-4 flex flex-wrap gap-3">
            {bom.images.map((image, index) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={index}
                src={image}
                alt={`视图 ${index + 1}`}
                className="h-28 w-28 border border-neutral-300 object-contain"
              />
            ))}
          </div>
        ) : null}

        <BomTable title="需打印" rows={printRows} />
        {purchaseRows.length > 0 ? <BomTable title="需采购" rows={purchaseRows} /> : null}

        <p className="mt-3 text-[10px] text-neutral-500">
          序号与 3D 视口爆炸图标注一一对应；数量来自 bom() 宏与装配实例，未做估算。
        </p>

        <div className="mt-6 flex gap-2 print:hidden">
          <button
            type="button"
            onClick={() => window.print()}
            className="rounded-full bg-black px-4 py-1.5 text-xs text-white"
          >
            打印 / 存为 PDF
          </button>
          <Link
            href="/dev/model"
            className="rounded-full border border-neutral-300 px-4 py-1.5 text-xs text-neutral-600"
          >
            返回工作台
          </Link>
        </div>
      </div>
    </main>
  );
}

function BomTable({ title, rows }: { title: string; rows: { no: number; name: string; qty: number }[] }) {
  return (
    <section className="mt-5">
      <h2 className="text-sm font-medium">{title}</h2>
      <table className="mt-2 w-full border-collapse text-xs">
        <thead>
          <tr className="border-b border-neutral-300 text-left text-neutral-500">
            <th className="w-12 py-1.5 font-normal">序号</th>
            <th className="py-1.5 font-normal">名称</th>
            <th className="w-20 py-1.5 text-right font-normal">数量</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.no} className="border-b border-neutral-200">
              <td className="py-1.5 font-mono">{row.no}</td>
              <td className="py-1.5">{row.name}</td>
              <td className="py-1.5 text-right font-mono">×{row.qty}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

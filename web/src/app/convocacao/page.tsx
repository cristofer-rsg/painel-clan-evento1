import type { Metadata } from "next";
import ConvocacaoClient from "@/components/convocacao-client";

export const metadata: Metadata = { title: "Convocação para guerra" };
export const dynamic = "force-dynamic";

export default function ConvocacaoPage() {
  return <ConvocacaoClient />;
}

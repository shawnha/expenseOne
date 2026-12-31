export async function downloadTransfer(payload: {
  scope: "registered" | "requests" | "pending";
  company: string;
  month?: string;
  receiver: string;
  selected: { id: string; version: string }[];
}, filename: string) {
  const res = await fetch("/api/admin/brand-settlements/transfer-file", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok || !res.headers.get("content-type")?.includes("application/vnd.ms-excel")) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error?.message ?? "파일을 받지 못했습니다. 로그인 상태를 확인하세요.");
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(await res.blob());
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

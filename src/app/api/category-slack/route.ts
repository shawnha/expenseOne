import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, handleError, requireAdmin, requireAuth, validateOrigin } from "@/lib/api-utils";
import { mutedCategoryKeys, setCategorySlack } from "@/services/category-slack.service";

export async function GET() {
  try {
    const user = await requireAuth();
    const muted = await mutedCategoryKeys(user.role !== "ADMIN");
    return NextResponse.json({ muted, admin: user.role === "ADMIN" }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    return handleError(err);
  }
}

const input = z.object({
  category: z.string().trim().min(1).max(100),
  enabled: z.boolean().optional(),
  shared: z.boolean().optional(),
}).refine(row => row.enabled !== undefined || row.shared !== undefined);

export async function PUT(request: NextRequest) {
  try {
    const csrfError = validateOrigin(request);
    if (csrfError) return csrfError;
    const admin = await requireAdmin();
    const parsed = input.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("VALIDATION_ERROR", "카테고리 설정을 확인하세요.");
    const saved = await setCategorySlack(parsed.data.category, parsed.data.enabled, admin.id, parsed.data.shared);
    return NextResponse.json({ ok: true, ...saved });
  } catch (err) {
    return handleError(err);
  }
}

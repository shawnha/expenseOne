import { NextRequest, NextResponse } from "next/server";
import { handleError, requireAuth, validateUUID } from "@/lib/api-utils";
import { sharedNames } from "@/services/category-slack.service";
import { getSharedCategories } from "@/services/category.service";

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    const companyId = validateUUID(request.nextUrl.searchParams.get("companyId") ?? "");
    const [global, local] = await Promise.all([sharedNames(), getSharedCategories(user.id, companyId)]);
    const categories = [...global, ...local];
    return NextResponse.json({ categories }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    return handleError(err);
  }
}

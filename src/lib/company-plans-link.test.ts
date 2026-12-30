import test from "node:test";
import assert from "node:assert/strict";
import { companyPlansLink } from "./company-plans-link";

test("담당 법인이 하나면 자동 선택하고 비용 검색어를 유지한다", () => {
  const link = companyPlansLink([{id: "p", slug: "partners"}], undefined, " 라무드 & 목도리 ");
  const url = new URL(link, "https://example.org");
  assert.equal(url.searchParams.get("companyId"), "p");
  assert.equal(url.searchParams.get("search"), "라무드 & 목도리");
});

test("법인 비용의 slug와 정산의 ID를 모두 지원하며 미등록 값은 전달하지 않는다", () => {
  const companies = [{id: "p", slug: "partners"}, {id: "r", slug: "retail"}];
  assert.equal(companyPlansLink(companies, "partners"), "/plans?companyId=p");
  assert.equal(companyPlansLink(companies, "r"), "/plans?companyId=r");
  assert.equal(companyPlansLink(companies, "other"), "/plans");
  assert.equal(companyPlansLink(companies), "/plans");
});

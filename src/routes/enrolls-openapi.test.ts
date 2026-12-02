import { describe, expect, it } from "bun:test";
import { openapi } from "@elysiajs/openapi";
import { type AnyElysia, Elysia } from "elysia";
import adminEnrollById from "./admins/enrolls/[id]";
import adminEnrolls from "./admins/enrolls/index";
import evaluatorEnrollById from "./evaluators/enrolls/[id]";
import evaluatorEnrolls from "./evaluators/enrolls/index";
import officerEnrollById from "./provincialOfficers/enrolls/[id]";
import officerEnrolls from "./provincialOfficers/enrolls/index";

// #82: a new Enrollment stores no Evaluator ids, so every staff Enrollment read must document the
// three ids as nullable. Route modules construct the Drizzle client but open no connection.

const EVALUATOR_IDS = ["evalDohId", "evalOdpcId", "evalMentalId"] as const;

const ROUTES: [string, (app: AnyElysia) => AnyElysia][] = [
  ["/admins/enrolls", adminEnrolls],
  ["/admins/enrolls/:id", adminEnrollById],
  ["/evaluators/enrolls", evaluatorEnrolls],
  ["/evaluators/enrolls/:id", evaluatorEnrollById],
  ["/provincialOfficers/enrolls", officerEnrolls],
  ["/provincialOfficers/enrolls/:id", officerEnrollById],
];

type JsonSchema = { [key: string]: unknown };

function findProperty(node: unknown, name: string): JsonSchema | undefined {
  if (typeof node !== "object" || node === null) return undefined;
  const properties = (node as { properties?: Record<string, JsonSchema> }).properties;
  if (properties?.[name]) return properties[name];
  for (const child of Object.values(node)) {
    const found = findProperty(child, name);
    if (found) return found;
  }
  return undefined;
}

const acceptsNull = (schema: JsonSchema | undefined) =>
  (schema?.anyOf as JsonSchema[] | undefined)?.some((branch) => branch.type === "null") ?? false;

describe("#82 — OpenAPI documents the Enrollment evaluator ids as nullable", async () => {
  const app = ROUTES.reduce<AnyElysia>(
    (built, [prefix, route]) => built.use(new Elysia({ prefix }).use(route)),
    new Elysia().use(openapi({ path: "document" })),
  );
  const document = (await (
    await app.handle(new Request("http://localhost/document/json"))
  ).json()) as { paths: Record<string, { get: { responses: Record<string, unknown> } }> };

  for (const [prefix] of ROUTES) {
    const path = prefix.replace(":id", "{id}");
    it(`GET ${path} returns the three ids as integer or null`, () => {
      const ok = document.paths[path]?.get.responses["200"];
      expect(ok).toBeDefined();
      for (const id of EVALUATOR_IDS) {
        expect(acceptsNull(findProperty(ok, id))).toBe(true);
      }
    });
  }
});

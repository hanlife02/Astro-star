import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

const baseContentSchema = z.looseObject({
  routeSlug: z.union([z.string(), z.number()]).optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  image: z.string().optional(),
  createdAt: z.union([z.string(), z.date()]).optional(),
  updatedAt: z.union([z.string(), z.date()]).optional(),
  published: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  type: z.string().optional(),
});

function isAllowedProjectLink(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false;

  if (trimmed.startsWith("/")) {
    return !trimmed.startsWith("//") && !trimmed.startsWith("/\\");
  }

  if (!/^https?:\/\//i.test(trimmed)) {
    return false;
  }

  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

const optionalProjectLinkSchema = z
  .string()
  .refine(isAllowedProjectLink, {
    message:
      "Project links must use http://, https://, or a root-relative / path.",
  })
  .optional();

export const projectSchema = baseContentSchema.extend({
  projectUrl: optionalProjectLinkSchema,
  docUrl: optionalProjectLinkSchema,
});

const pageSchema = z.object({
  title: z.string().min(1),
  heading: z.string().optional(),
  description: z.string().optional(),
  createdAt: z.union([z.string(), z.date()]).optional(),
  updatedAt: z.union([z.string(), z.date()]).optional(),
  background: z
    .enum(["home", "code-rain", "constellation", "content"])
    .optional(),
  tocTitle: z.string().optional(),
});

const blog = defineCollection({
  loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/blog" }),
  schema: baseContentSchema,
});

const note = defineCollection({
  loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/note" }),
  schema: baseContentSchema,
});

const project = defineCollection({
  loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/project" }),
  schema: projectSchema,
});

const page = defineCollection({
  loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/page" }),
  schema: pageSchema,
});

export const collections = {
  blog,
  note,
  project,
  page,
};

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
    .enum(["home", "code-rain", "constellation", "content", "moment"])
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

export function isAllowedMomentImageUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return isAllowedProjectLink(trimmed);
}

export const momentImageUrlSchema = z.string().refine(isAllowedMomentImageUrl, {
  message:
    "Moment external image URLs must use http://, https://, or a root-relative / path.",
});

const moment = defineCollection({
  loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/moment" }),
  schema: ({ image }) =>
    z.object({
      title: z.string().min(1),
      // Keep URL/public-path string branch FIRST: Astro's content-layer
      // image() transforms any string into an __ASTRO_IMAGE_ import.
      image: z.union([momentImageUrlSchema, image()]),
      alt: z.string().optional(),
      caption: z.string().optional(),
      takenAt: z.union([z.string(), z.date()]).optional(),
      createdAt: z.union([z.string(), z.date()]).optional(),
      location: z.string().optional(),
      coordinates: z.string().optional(),
      latitude: z.number().min(-90).max(90).optional(),
      longitude: z.number().min(-180).max(180).optional(),
      altitude: z.union([z.number(), z.string()]).optional(),
      device: z.string().optional(),
      camera: z.string().optional(),
      lens: z.string().optional(),
      focalLength: z.union([z.number(), z.string()]).optional(),
      aperture: z.union([z.number(), z.string()]).optional(),
      shutter: z.union([z.number(), z.string()]).optional(),
      iso: z.union([z.number(), z.string()]).optional(),
      ev: z.union([z.number(), z.string()]).optional(),
      dimensions: z.string().optional(),
      megapixels: z.union([z.number(), z.string()]).optional(),
      format: z.string().optional(),
      fileSize: z.string().optional(),
      colorSpace: z.string().optional(),
      hdr: z.boolean().optional(),
      livePhoto: z.boolean().optional(),
      raw: z.boolean().optional(),
      mode: z.string().optional(),
      album: z.string().optional(),
      featured: z.boolean().optional(),
      aspect: z
        .enum(["auto", "landscape", "portrait", "square", "wide"])
        .optional(),
      published: z.boolean().optional(),
    }),
});

const page = defineCollection({
  loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/page" }),
  schema: pageSchema,
});

export const collections = {
  blog,
  note,
  project,
  moment,
  page,
};

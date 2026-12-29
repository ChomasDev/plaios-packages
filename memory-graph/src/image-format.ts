// Base64 plus its JSON envelope must fit the host's 1,000,000-character request body.
export const MAX_IMAGE_UPLOAD_BYTES = 700 * 1024;
export const MAX_STORED_IMAGE_BYTES = 25 * 1024 * 1024;
export const IMAGE_ROLES = ["reference", "character_sheet", "alt_form", "location_ref", "start_frame"] as const;
export const RASTER_EXTENSIONS = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
} as const;

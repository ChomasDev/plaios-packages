import { useId, useState } from "react";
import type { GraphImageActions, GraphImageDto, GraphImageQueries } from "./graph-view-model.js";
import { IMAGE_ROLES, MAX_IMAGE_UPLOAD_BYTES, RASTER_EXTENSIONS } from "./image-format.js";

interface Props {
  nodeId: string;
  actions: GraphImageActions;
  queries: GraphImageQueries;
}

export function GraphImagePanel({ nodeId, actions, queries }: Props) {
  const roleOptions = useId();
  const [images, setImages] = useState<GraphImageDto[]>();
  const [preview, setPreview] = useState<{ id: string; url: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function run(operation: () => Promise<void>) {
    if (busy) return;

    setBusy(true);
    setError(undefined);

    try {
      await operation();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Image unavailable");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="graph-image-panel" aria-label="Node images" aria-busy={busy}>
      <div className="graph-image-buttons">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setPreview(undefined);

            if (images) {
              setImages(undefined);

              return;
            }

            void run(async () => setImages(await queries.images(nodeId)));
          }}
        >
          {images ? "Hide images (" + images.length + ")" : "Manage images"}
        </button>
        {busy && <span role="status">Working…</span>}
      </div>
      {error && <p className="text-destructive" role="alert">{error}</p>}
      {images && <>
        <datalist id={roleOptions}>
          {IMAGE_ROLES.map((role) => <option key={role} value={role} />)}
        </datalist>
        {images.map((image) => (
          <form
            key={image.id}
            onSubmit={(event) => {
              event.preventDefault();
              const fields = readFields(event.currentTarget);

              void run(async () => setImages(await actions.updateImage({ id: image.id, ...fields })));
            }}
          >
            {preview?.id === image.id && <img src={preview.url} alt={image.caption || image.role} />}
            <div className="graph-image-buttons">
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(async () => setPreview(
                  preview?.id === image.id ? undefined : { id: image.id, url: await queries.image(image.id) },
                ))}
              >
                {preview?.id === image.id ? "Close preview" : "Preview"}
              </button>
              <span>{image.mimeType.split("/")[1]?.toUpperCase()} · {Math.ceil(image.bytes / 1024)} KiB</span>
            </div>
            <ImageFields image={image} roleOptions={roleOptions} />
            <div className="graph-image-buttons">
              <button disabled={busy}>Save changes</button>
              <button
                type="button"
                className="text-destructive"
                disabled={busy}
                onClick={() => {
                  if (!window.confirm("Remove this image and its file permanently?")) return;

                  void run(async () => {
                    setImages(await actions.removeImage(image.id));
                    setPreview(undefined);
                  });
                }}
              >
                Remove
              </button>
            </div>
          </form>
        ))}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const file = new FormData(form).get("image");
            const fields = readFields(form);

            void run(async () => {
              if (!(file instanceof File) || !file.size || file.size > MAX_IMAGE_UPLOAD_BYTES) {
                throw new Error("Choose an image up to 700 KiB.");
              }

              const dataUrl = await fileData(file);
              setImages(await actions.addImage({ nodeId, dataUrl, ...fields }));
              form.reset();
            });
          }}
        >
          <label>
            Add PNG, JPEG, GIF or WebP up to 700 KiB
            <input required name="image" type="file" accept={Object.keys(RASTER_EXTENSIONS).join(",")} />
          </label>
          <ImageFields roleOptions={roleOptions} />
          <button disabled={busy}>Attach image</button>
        </form>
      </>}
    </section>
  );
}

function ImageFields({ image, roleOptions }: { image?: GraphImageDto; roleOptions: string }) {
  return (
    <>
      <label>
        Caption
        <input name="caption" defaultValue={image?.caption} maxLength={500} />
      </label>
      <label>
        Role
        <input name="role" required list={roleOptions} defaultValue={image?.role ?? "reference"} maxLength={40} />
      </label>
    </>
  );
}

function readFields(form: HTMLFormElement) {
  const fields = new FormData(form);

  return { caption: String(fields.get("caption")), role: String(fields.get("role")).trim().toLowerCase() };
}

function fileData(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reader.onabort = () => reject(new Error("Cannot read this file"));
    reader.readAsDataURL(file);
  });
}

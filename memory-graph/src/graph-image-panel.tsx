import { Button, Input, Label, Notice } from "@plaios/microfrontend";
import { useId, useState } from "react";
import type { GraphImageActions, GraphImageDto, GraphImageQueries } from "./graph-view-model.js";
import { IMAGE_ROLES, MAX_IMAGE_UPLOAD_BYTES, RASTER_EXTENSIONS } from "./image-format.js";

interface Props {
  nodeId: string;
  actions: GraphImageActions;
  queries: GraphImageQueries;
}

/** What each stored role means. The stored value stays the same in every language. */
const ROLE_NAMES: Record<(typeof IMAGE_ROLES)[number], string> = {
  reference: "Riferimento",
  character_sheet: "Scheda del personaggio",
  alt_form: "Altro aspetto",
  location_ref: "Luogo",
  start_frame: "Primo fotogramma",
};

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
      setError(reason instanceof Error ? reason.message : "Immagine non disponibile.");
    } finally {
      setBusy(false);
    }
  }

  function toggle() {
    setPreview(undefined);

    if (images) setImages(undefined);
    else void run(async () => setImages(await queries.images(nodeId)));
  }

  return (
    <section className="graph-image-panel space-y-4" aria-label="Immagini del nodo" aria-busy={busy}>
      <Button variant="outline" size="sm" disabled={busy} onClick={toggle}>
        {images ? `Nascondi immagini (${images.length})` : "Mostra immagini"}
      </Button>
      {error ? <Notice tone="error" className="text-sm">{error}</Notice> : null}
      {images ? (
        <div className="divide-y">
          <datalist id={roleOptions}>
            {IMAGE_ROLES.map((role) => <option key={role} value={role}>{ROLE_NAMES[role]}</option>)}
          </datalist>
          {images.map((image) => {
            const open = preview?.id === image.id;

            return (
              <form
                key={image.id}
                className="space-y-3 pb-5 [&+form]:pt-5"
                onSubmit={(event) => {
                  event.preventDefault();
                  const fields = readFields(event.currentTarget);

                  void run(async () => setImages(await actions.updateImage({ id: image.id, ...fields })));
                }}
              >
                {open ? <img src={preview.url} alt={image.caption || image.role} className="max-h-64 w-full rounded-xl border object-contain" /> : null}
                <div className="flex items-center justify-between gap-3">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => void run(async () => setPreview(
                      open ? undefined : { id: image.id, url: await queries.image(image.id) },
                    ))}
                  >
                    {open ? "Chiudi" : "Guarda"}
                  </Button>
                  <span className="text-sm text-muted-foreground">
                    {image.mimeType.split("/")[1]?.toUpperCase()}, {Math.ceil(image.bytes / 1024)} KB
                  </span>
                </div>
                <ImageFields image={image} roleOptions={roleOptions} />
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" variant="outline" size="sm" disabled={busy}>Salva</Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    disabled={busy}
                    onClick={() => {
                      if (!window.confirm("Eliminare questa immagine e il suo file? Non potrai recuperarli.")) return;

                      void run(async () => {
                        setImages(await actions.removeImage(image.id));
                        setPreview(undefined);
                      });
                    }}
                  >
                    Elimina
                  </Button>
                </div>
              </form>
            );
          })}
          <form
            className="space-y-3 [form+&]:pt-5"
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const file = new FormData(form).get("image");
              const fields = readFields(form);

              void run(async () => {
                if (!(file instanceof File) || !file.size || file.size > MAX_IMAGE_UPLOAD_BYTES) {
                  throw new Error("Scegli un’immagine fino a 700 KB.");
                }

                const dataUrl = await fileData(file);
                setImages(await actions.addImage({ nodeId, dataUrl, ...fields }));
                form.reset();
              });
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor={`${roleOptions}-file`} className="block">Nuova immagine</Label>
              <Input
                id={`${roleOptions}-file`}
                required
                name="image"
                type="file"
                accept={Object.keys(RASTER_EXTENSIONS).join(",")}
                className="py-1.5 pl-1.5 text-sm file:mr-2 file:h-full file:rounded-md file:bg-muted file:px-2.5 file:text-sm file:font-medium"
              />
              <p className="text-[13px] text-muted-foreground">PNG, JPEG, GIF o WebP fino a 700 KB.</p>
            </div>
            <ImageFields roleOptions={roleOptions} />
            <Button type="submit" size="sm" disabled={busy}>Allega</Button>
          </form>
        </div>
      ) : null}
    </section>
  );
}

function ImageFields({ image, roleOptions }: { image?: GraphImageDto; roleOptions: string }) {
  const id = useId();

  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-caption`} className="block">Didascalia</Label>
        <Input id={`${id}-caption`} name="caption" defaultValue={image?.caption} maxLength={500} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-role`} className="block">Uso</Label>
        <Input id={`${id}-role`} name="role" required list={roleOptions} defaultValue={image?.role ?? "reference"} maxLength={40} />
      </div>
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
    reader.onerror = reader.onabort = () => reject(new Error("Non riesco a leggere questo file."));
    reader.readAsDataURL(file);
  });
}

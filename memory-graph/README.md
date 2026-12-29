# Graph Memory

`@plaios/memory-graph` implements the core `Memory`, `MemoryIndex` and
`AssetLibraryProvider` interfaces with a typed
property graph. It stores base nodes, dynamic type details, weighted edges, and
embeddings. Text recall combines exact phrases, weighted terms and vector
similarity, then explores a bounded number of related nodes.

## Install from the AgentOS Store

Open the dynamic app's **Store**, find **Graph Memory**, and choose **Install**.
The runtime automatically creates a dedicated SQLite namespace for the memory
instance, initializes its node, edge, and detail tables, and mounts the package's
management surface. No database path needs to be repeated in this package.

The management surface is a live 3D WebGL graph console with orbit, pan, zoom,
dragging, click-to-focus camera transitions, and a 2D Sigma fallback. Its default
context mode renders only the relationships around the selected or hovered node,
avoiding an unreadable full-graph edge cloud while preserving all edges in the
spatial force simulation. It includes node-type filters, local degree metrics, a
detailed inspector, full-edge mode, search, layout controls, memory creation,
refresh, per-node deletion, and protected graph clearing.

The host supplies the owner from `AGENT_OS_USER_ID`. The console only displays
that owner's nodes, relationships and counts. Both endpoints must belong to the
owner. The browser can submit `{ content: string }` to create a memory. Deletion
and clearing also use the host identity. Without a valid owner, the console
returns an empty graph and provides no actions.

Choose a node, then **Manage images**, to inspect its private references or
character sheets. The inspector accepts PNG, JPEG, GIF and WebP files up to
700 KiB and can read existing files up to 25 MiB. The owner can also grant a plugin
access to a single collection. Images stay out of ordinary memory recall. The host supplies the project root
through `cwd`. Keep the database and `.agent-os/data/memory-graph/images`
together when taking a backup. See [the upgrade guide](COMPATIBILITY.md) for
the changes to the 0.6.3 APIs and the staging checklist.

Start the app from the CLI with the following command.

```sh
npx plaios start
```

Then install `@plaios/memory-graph` from the Store.

## Runtime use

```ts
const memory = new GraphMemory({
  database: provider.scope("memory-graph"),
  ownerId: "user-1", // In a running host, use the authenticated host owner.
  accessBoost: 0.1,
  halfLifeMs: 30 * 24 * 60 * 60 * 1000,
  traversalDepth: 2,
});

await memory.remember({
  id: "met-alice",
  kind: "episodic",
  content: {
    people: [{ name: "Alice", role: "designer", hobbies: ["climbing"] }],
  },
  createdAt: new Date(),
  userId: "user-1",
});
```

The default hash embedder is deterministic and dependency-free. For semantic
production retrieval, inject a model-backed `EmbeddingProvider`. To use a
dedicated vector database, inject a `VectorStore`. Adapters only need
`upsert/query/remove`. A model-backed `EntityExtractor` can replace the
conservative built-in extractor for reliable entity recognition in free text.

`upsertNode`, `link`, and `neighbors` expose graph operations without changing
the `Memory` methods used by PLAIOS. Node `data` is dynamic JSON, and custom
node and edge type strings are supported alongside the built-in enums.

The memory instance also registers the `memory_graph_write` agent capability.
It lets the assistant create or update user-scoped entity nodes and explicit
relationships when a user asks it to remember how people, places, events, or
other durable concepts are connected.

## Choosing which memories to reinforce

The host can retrieve candidates without increasing their weight or access
count. It can then reward only the entries used in the response.

```ts
const candidates = await memory.recall({
  userId: "user-1",
  text: "Alice",
  reinforce: false,
});
const selected = candidates.slice(0, 2);
await memory.reinforce(selected.map(({ id }) => id), "user-1");
```

By default, `get` and `recall` still apply the configured access boost.
`reinforce` ignores missing IDs, duplicates and records owned by someone else.
Use `associate({ userId, sourceId, targetId, type })` for a new relationship.
Both records must exist and belong to that user. The host must supply a trusted
user ID for every request. Only the host should expose a scoped
`Memory` view to plugins. Collection records remain searchable by the owner.
Ordinary `remember`, `forget` and `clear` cannot replace or delete them. The
owner can explicitly delete them or clear the graph in the inspector.

Writes and ownership checks are serialized per database namespace within one
process. Run one host per namespace. The database interface provides no
cross-process transaction for these checks.

## Private asset collections

The host calls `openAssets({ ownerId, namespace })` after an explicit grant.
It supplies each consumer with a revocable `AssetLibrary` view. The consumer
never selects the owner or namespace and receives no graph or filesystem handle.
For example, given the injected `assets` and a PNG in a `Uint8Array`:

```ts
const person = await assets.save({
  type: "character", label: "Ada", data: { color: "red" },
});
await assets.attach(person.id, { bytes: png, mimeType: "image/png", role: "reference" });
const pictures = await assets.images(person.id, "reference");
```

- `list(type)` returns the collection's records. `save` assigns a stable ID to
  each owner, namespace, type and normalized label. Save the returned ID.
  Repeated saves merge top-level fields. An explicit ID must match an existing
  record with the same type and label. `remove(id)` also removes its images.
- `link` accepts two records in this collection. `linkNamed` returns a boolean
  and links only when exactly one generic entity of an allowed type matches the
  name and owner. Ordinary associations can preserve the host's
  `retrieved-context` reference from a working chat message to a record.
- `attach` and `readImage` use validated PNG, JPEG, GIF or WebP bytes up to
  25 MiB. `images` lists descriptors and `removeImage` deletes a single image.
  Record attributes use plain JSON. Supply no identity, graph fields, paths
  or URLs. Image metadata accepts up to 32 string values of 16,384 characters
  each, with names matching `^[a-zA-Z][a-zA-Z0-9_-]{0,63}$`. Names for identity,
  permissions, secrets, file properties and graph internals are reserved.
  Application annotations are stored separately from storage paths, ownership
  metadata and integrity hashes.

## Long documents and upgrades

The default settings split durable text over 1,200 characters into passages of
roughly 700 characters. Set `chunkThresholdChars` and `chunkTargetChars` to
positive integers to tune these sizes. Working turns and structured values stay
whole. The original remains available through `get(id)`, while text recall
ranks individual passages. Each passage carries `chunkOf`, a zero-based
`chunkIndex`, and `chunkCount`. Its `part-of` edge points to the original.

Saving the original again replaces its passages and removes obsolete ones.
Deleting the original also removes its generated passages. Existing unsplit
documents remain searchable until they are next saved, with no background
rewrite. The built-in hash embedder searches a bounded set of candidates
(`fallbackScanLimit`, default 5,000). A dedicated vector store can select
candidates directly for larger collections.

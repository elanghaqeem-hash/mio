import type {
  CreativeAssetReference,
  CreativeCommand,
  CreativeCommandEnvelope,
  CreativeDocument,
  CreativeDocumentValidation,
  CreativeNode,
  CreativeOperationRecord,
} from '../types/creativeDocument';

/**
 * An embedded asset is a data URL held inside the document, and the document is serialized whole on
 * every autosave. Without a bound, one pasted image would make every later save carry it. Large
 * sources belong in the project store as `source: 'project'`, which keeps a reference instead.
 */
export const MAX_EMBEDDED_ASSET_CHARS = 8 * 1024 * 1024;
const MAX_ASSET_ID_LENGTH = 256;

/** Returns the reasons this asset record is unusable, so both the validator and the commands that
 * write one refuse it for the same stated reason rather than two divergent ones. */
export const creativeAssetErrors = (assetId: string, asset: CreativeAssetReference | undefined): string[] => {
  const errors: string[] = [];
  if (!asset || typeof asset !== 'object') return [`Asset ${assetId} is not a record.`];
  // The key and the record must agree, or a lookup by id would reach a different asset than a scan
  // of the values, and node references resolve through the key.
  if (asset.id !== assetId) errors.push(`Asset ${assetId} is stored under a key that does not match its id ${asset.id}.`);
  if (typeof asset.id !== 'string' || !asset.id.trim() || asset.id.length > MAX_ASSET_ID_LENGTH) errors.push(`Asset ${assetId} needs an id of 1 to ${MAX_ASSET_ID_LENGTH} characters.`);
  if (typeof asset.name !== 'string' || !asset.name.trim()) errors.push(`Asset ${assetId} needs a name.`);
  if (typeof asset.mediaType !== 'string' || !/^[\w.+-]+\/[\w.+-]+$/.test(asset.mediaType)) errors.push(`Asset ${assetId} needs a media type of the form type/subtype.`);
  switch (asset.source) {
    // A project asset is a reference, so it must name the asset it refers to; nothing here can
    // check that the project still holds it, and this validator deliberately does not pretend to.
    case 'project':
      if (typeof asset.projectAssetId !== 'string' || !asset.projectAssetId.trim()) errors.push(`Asset ${assetId} is a project asset and needs a projectAssetId.`);
      break;
    case 'embedded':
      if (typeof asset.uri !== 'string' || !asset.uri.startsWith('data:')) errors.push(`Asset ${assetId} is embedded and needs a data URI.`);
      else if (asset.uri.length > MAX_EMBEDDED_ASSET_CHARS) errors.push(`Asset ${assetId} embeds ${asset.uri.length} characters, above the ${MAX_EMBEDDED_ASSET_CHARS} limit; store it as a project asset instead.`);
      break;
    case 'external':
      if (typeof asset.uri !== 'string' || !asset.uri.trim()) errors.push(`Asset ${assetId} is external and needs a uri.`);
      break;
    default:
      errors.push(`Asset ${assetId} has an unknown source.`);
  }
  return errors;
};

interface HistoryEntry {
  forward: CreativeCommand;
  inverse: CreativeCommand;
}

const clone = <T>(value: T): T => structuredClone(value);

const collectSubtree = (document: CreativeDocument, nodeId: string): CreativeNode[] => {
  const root = document.nodes[nodeId];
  if (!root) return [];
  const output: CreativeNode[] = [];
  const visit = (id: string): void => {
    const node = document.nodes[id];
    if (!node) return;
    output.push(clone(node));
    node.childIds.forEach(visit);
  };
  visit(nodeId);
  return output;
};

const siblingIds = (document: CreativeDocument, parentId: string | null): string[] =>
  parentId === null ? document.rootNodeIds : document.nodes[parentId]?.childIds ?? [];

const replaceSiblingIds = (document: CreativeDocument, parentId: string | null, ids: string[]): void => {
  if (parentId === null) document.rootNodeIds = ids;
  else document.nodes[parentId].childIds = ids;
};

const insertAt = (items: string[], value: string, index = items.length): string[] => {
  const output = items.filter((item) => item !== value);
  output.splice(Math.max(0, Math.min(index, output.length)), 0, value);
  return output;
};

export const validateCreativeDocument = (document: CreativeDocument): CreativeDocumentValidation => {
  const errors: string[] = [];
  const warnings: string[] = [];
  const nodeIds = new Set(Object.keys(document.nodes));
  const rootIds = new Set(document.rootNodeIds);

  if (document.schemaVersion < 1) errors.push('Unsupported creative document schema version.');
  if (!document.id.trim()) errors.push('Document ID is required.');
  if (rootIds.size !== document.rootNodeIds.length) errors.push('Root node IDs must be unique.');

  for (const rootId of document.rootNodeIds) {
    if (!nodeIds.has(rootId)) errors.push(`Root node ${rootId} does not exist.`);
    else if (document.nodes[rootId].parentId !== null) errors.push(`Root node ${rootId} cannot have a parent.`);
  }

  for (const node of Object.values(document.nodes)) {
    if (new Set(node.childIds).size !== node.childIds.length) errors.push(`Node ${node.id} has duplicate children.`);
    if (node.parentId === null && !rootIds.has(node.id)) errors.push(`Detached root node ${node.id}.`);
    if (node.parentId !== null && !nodeIds.has(node.parentId)) errors.push(`Node ${node.id} has missing parent ${node.parentId}.`);
    if (node.parentId !== null && !document.nodes[node.parentId]?.childIds.includes(node.id)) errors.push(`Parent link for ${node.id} is not reciprocal.`);
    for (const childId of node.childIds) {
      if (!nodeIds.has(childId)) errors.push(`Node ${node.id} has missing child ${childId}.`);
      else if (document.nodes[childId].parentId !== node.id) errors.push(`Child link ${node.id} -> ${childId} is not reciprocal.`);
    }
    for (const assetId of node.assetReferenceIds ?? []) {
      if (!document.assets[assetId]) errors.push(`Node ${node.id} references missing asset ${assetId}.`);
    }
  }

  // Assets were validated only as targets of a node reference, never as records in their own right,
  // so a malformed one passed as long as nothing pointed at it.
  const referencedAssetIds = new Set(Object.values(document.nodes).flatMap((node) => node.assetReferenceIds ?? []));
  for (const [assetId, asset] of Object.entries(document.assets ?? {})) {
    errors.push(...creativeAssetErrors(assetId, asset));
    // Not an error: a workspace may hold a source before a layer uses it, and removing the last
    // layer that used one should not invalidate the document. It is worth saying out loud, though,
    // because an embedded orphan is weight that every save carries for nothing.
    if (!referencedAssetIds.has(assetId)) warnings.push(`Asset ${assetId} is registered but no node references it.`);
  }

  const visited = new Set<string>();
  const active = new Set<string>();
  const visit = (id: string): void => {
    if (active.has(id)) { errors.push(`Cycle detected at node ${id}.`); return; }
    if (visited.has(id) || !document.nodes[id]) return;
    active.add(id);
    document.nodes[id].childIds.forEach(visit);
    active.delete(id);
    visited.add(id);
  };
  document.rootNodeIds.forEach(visit);
  if (visited.size !== nodeIds.size) errors.push('One or more nodes are unreachable from the document roots.');

  for (const selectedId of document.selection.nodeIds) if (!nodeIds.has(selectedId)) errors.push(`Selection references missing node ${selectedId}.`);
  if (document.selection.primaryNodeId && !document.selection.nodeIds.includes(document.selection.primaryNodeId)) errors.push('Primary selection must be included in nodeIds.');
  for (const track of document.timeline?.tracks ?? []) if (!nodeIds.has(track.nodeId)) warnings.push(`Timeline track ${track.id} targets missing node ${track.nodeId}.`);
  return { valid: errors.length === 0, errors, warnings };
};

export class CreativeDocumentKernel {
  private document: CreativeDocument;
  private readonly undoStack: HistoryEntry[] = [];
  private readonly redoStack: HistoryEntry[] = [];

  public constructor(document: CreativeDocument) {
    const validation = validateCreativeDocument(document);
    if (!validation.valid) throw new Error(`Invalid creative document: ${validation.errors.join(' ')}`);
    this.document = clone(document);
  }

  public snapshot(): CreativeDocument { return clone(this.document); }
  public canUndo(): boolean { return this.undoStack.length > 0; }
  public canRedo(): boolean { return this.redoStack.length > 0; }

  public execute(envelope: CreativeCommandEnvelope): CreativeDocument {
    const before = clone(this.document);
    let inverse: CreativeCommand;
    try {
      inverse = this.inverseFor(envelope.command);
      this.apply(envelope.command);
      this.finalize(envelope, 'execute');
      const validation = validateCreativeDocument(this.document);
      if (!validation.valid) throw new Error(`Creative command rejected: ${validation.errors.join(' ')}`);
    } catch (error) {
      this.document = before;
      throw error;
    }
    this.undoStack.push({ forward: clone(envelope.command), inverse });
    this.redoStack.length = 0;
    return this.snapshot();
  }

  public undo(actor: CreativeCommandEnvelope['actor'] = 'user'): CreativeDocument {
    const entry = this.undoStack.pop();
    if (!entry) return this.snapshot();
    this.apply(entry.inverse);
    this.finalize({ actor, command: entry.inverse }, 'undo');
    this.redoStack.push(entry);
    return this.snapshot();
  }

  public redo(actor: CreativeCommandEnvelope['actor'] = 'user'): CreativeDocument {
    const entry = this.redoStack.pop();
    if (!entry) return this.snapshot();
    this.apply(entry.forward);
    this.finalize({ actor, command: entry.forward }, 'redo');
    this.undoStack.push(entry);
    return this.snapshot();
  }

  private finalize(envelope: CreativeCommandEnvelope, action: CreativeOperationRecord['action']): void {
    const timestamp = envelope.timestamp ?? Date.now();
    this.document.revision += 1;
    this.document.updatedAt = timestamp;
    this.document.operations.push({
      id: envelope.id ?? `op_${timestamp}_${this.document.revision}`,
      timestamp,
      actor: envelope.actor ?? 'user',
      action,
      command: clone(envelope.command),
      revision: this.document.revision,
    });
  }

  private inverseFor(command: CreativeCommand): CreativeCommand {
    switch (command.type) {
      case 'node.create': return { type: 'node.delete', nodeId: command.node.id };
      case 'node.restore': return { type: 'batch', commands: command.placements.map(({ nodeId }) => ({ type: 'node.delete', nodeId })) };
      case 'node.update': {
        const node = this.requireNode(command.nodeId);
        const changes: Record<string, unknown> = {};
        for (const key of Object.keys(command.changes)) changes[key] = clone(node[key as keyof CreativeNode]);
        return { type: 'node.update', nodeId: node.id, changes } as CreativeCommand;
      }
      case 'node.delete': {
        const node = this.requireNode(command.nodeId);
        return {
          type: 'node.restore',
          nodes: collectSubtree(this.document, node.id),
          placements: [{ nodeId: node.id, parentId: node.parentId, index: siblingIds(this.document, node.parentId).indexOf(node.id) }],
        };
      }
      case 'node.reorder': {
        const node = this.requireNode(command.nodeId);
        const oldParentId = node.parentId;
        const oldIndex = siblingIds(this.document, oldParentId).indexOf(node.id);
        return { type: 'node.reorder', nodeId: node.id, parentId: oldParentId, index: oldIndex };
      }
      case 'selection.set': return { type: 'selection.set', ...clone(this.document.selection) };
      case 'document.update': {
        const changes: { name?: string; metadata?: Record<string, unknown>; timeline?: CreativeDocument['timeline'] | null } = {};
        if ('name' in command.changes) changes.name = this.document.name;
        if ('metadata' in command.changes) changes.metadata = clone(this.document.metadata);
        if ('timeline' in command.changes) changes.timeline = this.document.timeline ? clone(this.document.timeline) : null;
        return { type: 'document.update', changes } as CreativeCommand;
      }
      case 'asset.register': return { type: 'asset.remove', assetId: command.asset.id };
      case 'asset.update': {
        const asset = this.requireAsset(command.assetId);
        const changes: Record<string, unknown> = {};
        // Record the absence of a key as undefined, so undoing an update that ADDED a field removes
        // it again rather than leaving it behind.
        for (const key of Object.keys(command.changes)) changes[key] = clone(asset[key as keyof CreativeAssetReference]);
        return { type: 'asset.update', assetId: command.assetId, changes } as CreativeCommand;
      }
      case 'asset.remove': return { type: 'asset.register', asset: clone(this.requireAsset(command.assetId)) };
      case 'batch': {
        const sandbox = new CreativeDocumentKernel(this.snapshot());
        const inverses: CreativeCommand[] = [];
        for (const nested of command.commands) { inverses.unshift(sandbox.inverseFor(nested)); sandbox.apply(nested); }
        return { type: 'batch', commands: inverses };
      }
    }
  }

  private apply(command: CreativeCommand): void {
    switch (command.type) {
      case 'node.create': {
        if (this.document.nodes[command.node.id]) throw new Error(`Node ${command.node.id} already exists.`);
        if (command.node.parentId !== null) this.requireNode(command.node.parentId);
        this.document.nodes[command.node.id] = clone(command.node);
        replaceSiblingIds(this.document, command.node.parentId, insertAt(siblingIds(this.document, command.node.parentId), command.node.id, command.index));
        return;
      }
      case 'node.restore': {
        for (const node of command.nodes) if (this.document.nodes[node.id]) throw new Error(`Node ${node.id} already exists.`);
        for (const node of command.nodes) this.document.nodes[node.id] = clone(node);
        for (const placement of command.placements) {
          this.requireNode(placement.nodeId);
          if (placement.parentId !== null) this.requireNode(placement.parentId);
          replaceSiblingIds(this.document, placement.parentId, insertAt(siblingIds(this.document, placement.parentId), placement.nodeId, placement.index));
        }
        return;
      }
      case 'node.update': Object.assign(this.requireNode(command.nodeId), clone(command.changes)); return;
      case 'node.delete': {
        const node = this.requireNode(command.nodeId);
        replaceSiblingIds(this.document, node.parentId, siblingIds(this.document, node.parentId).filter((id) => id !== node.id));
        for (const removed of collectSubtree(this.document, node.id)) delete this.document.nodes[removed.id];
        const remaining = this.document.selection.nodeIds.filter((id) => Boolean(this.document.nodes[id]));
        this.document.selection = { nodeIds: remaining, primaryNodeId: remaining.includes(this.document.selection.primaryNodeId ?? '') ? this.document.selection.primaryNodeId : remaining[0] ?? null };
        return;
      }
      case 'node.reorder': {
        const node = this.requireNode(command.nodeId);
        if (command.parentId === node.id || collectSubtree(this.document, node.id).some((item) => item.id === command.parentId)) throw new Error('Cannot move a node beneath its own subtree.');
        if (command.parentId !== null) this.requireNode(command.parentId);
        replaceSiblingIds(this.document, node.parentId, siblingIds(this.document, node.parentId).filter((id) => id !== node.id));
        node.parentId = command.parentId;
        replaceSiblingIds(this.document, node.parentId, insertAt(siblingIds(this.document, node.parentId), node.id, command.index));
        return;
      }
      case 'selection.set': this.document.selection = { nodeIds: [...new Set(command.nodeIds)], primaryNodeId: command.primaryNodeId }; return;
      case 'document.update': {
        const changes = clone(command.changes);
        if (changes.timeline === null) {
          delete this.document.timeline;
          delete changes.timeline;
        }
        Object.assign(this.document, changes);
        return;
      }
      case 'asset.register': {
        const asset = command.asset;
        if (!asset || typeof asset !== 'object' || typeof asset.id !== 'string') throw new Error('Asset registration needs an asset with an id.');
        // A document migrated from a legacy shape may arrive without the map at all.
        this.document.assets ??= {};
        if (this.document.assets[asset.id]) throw new Error(`Asset ${asset.id} already exists.`);
        // Refuse with the specific reason here rather than letting the post-apply validation roll
        // the command back with a generic rejection: the caller should learn which field is wrong.
        const errors = creativeAssetErrors(asset.id, asset);
        if (errors.length) throw new Error(`Asset registration rejected: ${errors.join(' ')}`);
        this.document.assets[asset.id] = clone(asset);
        return;
      }
      case 'asset.update': {
        const asset = this.requireAsset(command.assetId);
        const next = { ...clone(asset), ...clone(command.changes), id: asset.id };
        const errors = creativeAssetErrors(asset.id, next as CreativeAssetReference);
        if (errors.length) throw new Error(`Asset update rejected: ${errors.join(' ')}`);
        // Assign over the stored record so a change that sets a key to undefined removes it, which
        // is what an undo of an added field needs.
        const writable = asset as unknown as Record<string, unknown>;
        for (const key of Object.keys(command.changes)) {
          const value = (command.changes as Record<string, unknown>)[key];
          if (value === undefined) delete writable[key];
          else writable[key] = clone(value);
        }
        return;
      }
      case 'asset.remove': {
        this.requireAsset(command.assetId);
        // Fail closed. Post-apply validation would also catch the dangling reference and roll back,
        // but naming the layers that still use the asset tells the caller what to do about it.
        const holders = Object.values(this.document.nodes).filter((node) => (node.assetReferenceIds ?? []).includes(command.assetId)).map((node) => node.id);
        if (holders.length) throw new Error(`Asset ${command.assetId} is still referenced by ${holders.join(', ')}.`);
        delete this.document.assets[command.assetId];
        return;
      }
      case 'batch': command.commands.forEach((nested) => this.apply(nested)); return;
    }
  }

  private requireNode(nodeId: string): CreativeNode {
    const node = this.document.nodes[nodeId];
    if (!node) throw new Error(`Node ${nodeId} does not exist.`);
    return node;
  }

  private requireAsset(assetId: string): CreativeAssetReference {
    const asset = this.document.assets?.[assetId];
    if (!asset) throw new Error(`Asset ${assetId} does not exist.`);
    return asset;
  }
}

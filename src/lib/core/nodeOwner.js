// The node whose settings are being shown, for the column pickers inside them.
//
// A node's editor (Cosinor, Fit trend, a free process...) holds ColumnSelectors for its inputs.
// The picker leaves out every column that would wire the node into itself (wiringCycles.js),
// so it has to know which node it belongs to. Every place that mounts a node editor wraps it
// in <NodeOwner owner={...}> (components/workflow/NodeOwner.svelte); the picker reads it here.
import { createContext } from 'svelte';

const [getContext, setContext, hasContext] = createContext();

/** Set by NodeOwner.svelte: a getter for the TableProcess or free process being edited. */
export const setNodeOwner = (getOwner) => setContext(getOwner);

/** The node whose editor this picker sits in, or null outside any node editor. */
export function nodeOwner() {
	return hasContext() ? getContext() : () => null;
}

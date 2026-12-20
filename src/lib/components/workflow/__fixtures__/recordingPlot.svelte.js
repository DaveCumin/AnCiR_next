// @ts-nocheck
// For embeddedPlotStableBox.svelte.test.js (with CountingPlot.svelte, which fills `layouts`).

/** A plot's inner class: `renderBox` and `viewPadFloor` reactive, every write recorded. */
export class RecordingPlotInner {
	#box = $state(null);
	#floor = $state(null);
	boxWrites = [];
	floorWrites = [];
	layouts = [];
	data = [{ y: { refId: 0 } }];
	get renderBox() {
		return this.#box;
	}
	set renderBox(v) {
		this.boxWrites.push(v);
		this.#box = v;
	}
	get viewPadFloor() {
		return this.#floor;
	}
	set viewPadFloor(v) {
		this.floorWrites.push(v);
		this.#floor = v;
	}
}

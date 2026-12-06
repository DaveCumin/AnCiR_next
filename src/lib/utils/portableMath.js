// @ts-nocheck
// portableMath.js: exp and log that give the SAME bits in every JavaScript engine.
//
// Why: Math.exp, Math.log, Math.sin and Math.cos are only required to be close (the spec
// says "implementation-approximated"), and engines differ in the last bit. Node 24 (V8 13.6)
// and Chrome 147 disagree on Math.exp for about 1 argument in 1,200 and on Math.log for
// about 1 in 280. A linear fit does not notice. An iterative nonlinear fit can: the
// Levenberg-Marquardt double logistic stops on a relative-improvement test, so one bit of
// difference in a sigmoid changes the step it stops on, and in a flat or ill-conditioned
// window (very steep edges, a weak rhythm) the reported onset, offset, rates and mesor move
// well past rounding. Study 53 (Evans 2015): a session built by the headless engine (Node)
// and recomputed in the browser differed in 64 output columns, onsets by up to 0.2 h.
//
// These are the fdlibm algorithms (Sun Microsystems, 1993; the e_exp.c and e_log.c that
// V8's own ieee754::exp and ieee754::log were ported from), written with nothing but IEEE
// 754 double +, -, *, / (correctly rounded, so identical everywhere; JavaScript never fuses
// a multiply and an add) and exact bit manipulation. Error under 1 ulp, as fdlibm.
// Constants are built from their fdlibm hex words so there is no decimal round trip.
//
// Use them in any computation whose result can depend on the last bit (iterative fits with
// a stopping rule); closed-form arithmetic can keep Math.*.

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);
// Word order of the double in memory (little-endian on every platform a browser runs on,
// but checked rather than assumed).
const LE = (() => {
	f64[0] = 1;
	return u32[1] === 0x3ff00000;
})();
const HI = LE ? 1 : 0;
const LO = LE ? 0 : 1;

function fromWords(hi, lo) {
	u32[HI] = hi >>> 0;
	u32[LO] = lo >>> 0;
	return f64[0];
}
function hiWord(x) {
	f64[0] = x;
	return u32[HI] | 0;
}
function loWord(x) {
	f64[0] = x;
	return u32[LO] >>> 0;
}
function withHiWord(x, hi) {
	f64[0] = x;
	u32[HI] = hi >>> 0;
	return f64[0];
}

// ─── exp (fdlibm e_exp.c) ─────────────────────────────────────────────────────

const O_THRESHOLD = fromWords(0x40862e42, 0xfefa39ef); // 709.782712893384
const U_THRESHOLD = fromWords(0xc0874910, 0xd52d3051); // -745.1332191019411
const LN2_HI = fromWords(0x3fe62e42, 0xfee00000);
const LN2_LO = fromWords(0x3dea39ef, 0x35793c76);
const INV_LN2 = fromWords(0x3ff71547, 0x652b82fe);
const P1 = fromWords(0x3fc55555, 0x5555553e);
const P2 = fromWords(0xbf66c16c, 0x16bebd93);
const P3 = fromWords(0x3f11566a, 0xaf25de2c);
const P4 = fromWords(0xbebbbd41, 0xc5d26bf1);
const P5 = fromWords(0x3e663769, 0x72bea4d0);
const TWO_M1000 = fromWords(0x01700000, 0); // 2^-1000
const HUGE = 1e300;

/**
 * e^x, bit-identical in every JavaScript engine (fdlibm __ieee754_exp).
 * @param {number} x
 * @returns {number}
 */
export function pexp(x) {
	x = +x;
	let hx = hiWord(x);
	const xsb = (hx >>> 31) & 1;
	hx &= 0x7fffffff;

	if (hx >= 0x40862e42) {
		if (hx >= 0x7ff00000) {
			if (((hx & 0xfffff) | loWord(x)) !== 0) return x + x; // NaN
			return xsb === 0 ? x : 0; // exp(+-Infinity)
		}
		if (x > O_THRESHOLD) return HUGE * HUGE; // overflow
		if (x < U_THRESHOLD) return TWO_M1000 * TWO_M1000; // underflow
	}

	let hi = 0;
	let lo = 0;
	let k = 0;
	if (hx > 0x3fd62e42) {
		// |x| > 0.5 ln2
		if (hx < 0x3ff0a2b2) {
			// and |x| < 1.5 ln2
			hi = xsb === 0 ? x - LN2_HI : x + LN2_HI;
			lo = xsb === 0 ? LN2_LO : -LN2_LO;
			k = 1 - xsb - xsb;
		} else {
			k = Math.trunc(INV_LN2 * x + (xsb === 0 ? 0.5 : -0.5));
			const t = k;
			hi = x - t * LN2_HI; // t * LN2_HI is exact here
			lo = t * LN2_LO;
		}
		x = hi - lo;
	} else if (hx < 0x3e300000) {
		// |x| < 2^-28
		return 1 + x;
	}

	const t = x * x;
	const c = x - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
	if (k === 0) return 1 - ((x * c) / (c - 2) - x);
	const y = 1 - (lo - (x * c) / (2 - c) - hi);
	if (k >= -1021) {
		if (k === 1024) return y * 2 * fromWords(0x7fe00000, 0); // y * 2^1024
		return withHiWord(y, hiWord(y) + (k << 20));
	}
	return withHiWord(y, hiWord(y) + ((k + 1000) << 20)) * TWO_M1000;
}

// ─── log (fdlibm e_log.c) ─────────────────────────────────────────────────────

const TWO54 = fromWords(0x43500000, 0);
const LG1 = fromWords(0x3fe55555, 0x55555593);
const LG2 = fromWords(0x3fd99999, 0x9997fa04);
const LG3 = fromWords(0x3fd24924, 0x94229359);
const LG4 = fromWords(0x3fcc71c5, 0x1d8e78af);
const LG5 = fromWords(0x3fc74664, 0x96cb03de);
const LG6 = fromWords(0x3fc39a09, 0xd078c69f);
const LG7 = fromWords(0x3fc2f112, 0xdf3e5244);

/**
 * Natural logarithm, bit-identical in every JavaScript engine (fdlibm __ieee754_log).
 * @param {number} x
 * @returns {number}
 */
export function plog(x) {
	x = +x;
	let hx = hiWord(x);
	const lx = loWord(x);
	let k = 0;
	if (hx < 0x00100000) {
		// x < 2^-1022 (including negatives, whose high word is negative as an int)
		if (((hx & 0x7fffffff) | lx) === 0) return -Infinity; // log(+-0)
		if (hx < 0) return NaN; // log(negative)
		k -= 54;
		x *= TWO54; // subnormal: scale up
		hx = hiWord(x);
	}
	if (hx >= 0x7ff00000) return x + x; // Infinity or NaN
	k += (hx >> 20) - 1023;
	hx &= 0x000fffff;
	const i0 = (hx + 0x95f64) & 0x100000;
	x = withHiWord(x, hx | (i0 ^ 0x3ff00000)); // normalise x or x/2
	k += i0 >> 20;
	const f = x - 1;
	if ((0x000fffff & (2 + hx)) < 3) {
		// |f| < 2^-20
		if (f === 0) {
			if (k === 0) return 0;
			return k * LN2_HI + k * LN2_LO;
		}
		const R = f * f * (0.5 - 0.3333333333333333 * f);
		if (k === 0) return f - R;
		return k * LN2_HI - (R - k * LN2_LO - f);
	}
	const s = f / (2 + f);
	const dk = k;
	const z = s * s;
	let i = hx - 0x6147a;
	const w = z * z;
	const j = 0x6b851 - hx;
	const t1 = w * (LG2 + w * (LG4 + w * LG6));
	const t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
	i |= j;
	const R = t2 + t1;
	if (i > 0) {
		const hfsq = 0.5 * f * f;
		if (k === 0) return f - (hfsq - s * (hfsq + R));
		return dk * LN2_HI - (hfsq - (s * (hfsq + R) + dk * LN2_LO) - f);
	}
	if (k === 0) return f - s * (f - R);
	return dk * LN2_HI - (s * (f - R) - dk * LN2_LO - f);
}

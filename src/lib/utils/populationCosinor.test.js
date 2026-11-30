// @ts-nocheck
import { describe, it, expect } from 'vitest';
import tQuantile from '@stdlib/stats-base-dists-t-quantile';
import {
	populationCosinor,
	ellipsePoleDistances,
	ellipsePoleTangents,
	fUpperQuantile2,
	POPULATION_COSINOR_MIN_K
} from './populationCosinor.js';

// The ten individuals of the R cross-check below.
const MESOR = [10.2, 11.5, 9.8, 10.9, 12.1, 10.4, 9.5, 11.0, 10.7, 11.8];
const AMP = [3.1, 2.4, 3.8, 2.9, 3.3, 1.9, 2.7, 3.5, 2.2, 3.0];
const ACRO = [14.2, 15.1, 13.0, 16.4, 14.8, 12.5, 15.9, 13.6, 17.2, 14.0];

describe('populationCosinor: reference values', () => {
	// Generated 2026-11-30 with R 4.5.2 and cosinor2 0.2.1 (installed to a temporary library):
	//
	//   library(cosinor2)
	//   mesor <- c(10.2, 11.5, 9.8, 10.9, 12.1, 10.4, 9.5, 11.0, 10.7, 11.8)
	//   amp   <- c(3.1, 2.4, 3.8, 2.9, 3.3, 1.9, 2.7, 3.5, 2.2, 3.0)
	//   acro  <- c(14.2, 15.1, 13.0, 16.4, 14.8, 12.5, 15.9, 13.6, 17.2, 14.0)
	//   period <- 24; k <- 10; alpha <- 0.05; time <- seq(0, 46, by = 2)
	//   # noise-free series, so each subject's lm fit returns exactly these parameters
	//   dat <- t(sapply(1:k, function(i) mesor[i] + amp[i]*cos(2*pi*(time - acro[i])/period)))
	//   fit <- population.cosinor.lm(as.data.frame(dat), time, period, plot = FALSE)
	//   fit$coefficients   # MESOR 10.79, Amplitude 2.70324414281044, Acrophase -3.81675072373344 rad
	//   cosinor.detect(fit)  # F 92.5504115100866, df 2 and 8, p 2.94593695734154e-06
	//   fit$conf.ints[, "MESOR"]  # 10.1844532077599, 11.3955467922401
	//   # independent of cosinor2: Hotelling's T^2 by matrix algebra, and manova
	//   b <- amp*cos(2*pi*acro/period); g <- amp*sin(2*pi*acro/period)
	//   X <- cbind(b, g); m <- colMeans(X); S <- cov(X)
	//   T2 <- k * t(m) %*% solve(S) %*% m          # 208.238425897695
	//   (k-2)/(2*(k-1)) * T2                       # 92.5504115100866
	//   summary(manova(X ~ 1), intercept = TRUE, test = "Hotelling-Lawley")  # approx F 92.5504115100866
	//   # conservative limits by brute force over 4,000,001 points of the Eq. 23 ellipse
	//   c2 <- 2*(k-1)*qf(1-alpha, 2, k-2)/(k*(k-2)); L <- t(chol(c2*S))
	//   th <- seq(0, 2*pi, length.out = 4000001)
	//   P <- sweep(t(L %*% rbind(cos(th), sin(th))), 2, m, "+")
	//   range(sqrt(rowSums(P^2)))                  # 2.06983817212613, 3.4101019236637
	//   phi <- atan2(m[2], m[1]); ang <- atan2(P[,2], P[,1]) - phi
	//   (phi + range(ang)) * period/(2*pi)         # 13.3169968980001, 16.129218572157
	const res = populationCosinor(
		{ mesor: MESOR, amplitude: AMP, acrophase: ACRO },
		{ unit: 'hours', period: 24, alpha: 0.05 }
	);

	it('matches cosinor2 for the estimates, the F test and the MESOR interval', () => {
		expect(res.ok).toBe(true);
		expect(res.k).toBe(10);
		expect(res.mesor).toBeCloseTo(10.79, 12);
		expect(res.amplitude).toBeCloseTo(2.70324414281044, 12);
		// cosinor2 reports a negative angle in radians: -3.81675072373344 rad = 14.5789138615619 h
		expect(res.acrophase).toBeCloseTo((3.81675072373344 * 24) / (2 * Math.PI), 10);
		expect(res.acrophase).toBeCloseTo(14.5789138615619, 10);
		expect(res.F).toBeCloseTo(92.5504115100866, 9);
		expect(res.df1).toBe(2);
		expect(res.df2).toBe(8);
		expect(res.pValue / 2.94593695734154e-6).toBeCloseTo(1, 9);
		expect(res.mesorCI[0]).toBeCloseTo(10.1844532077599, 10);
		expect(res.mesorCI[1]).toBeCloseTo(11.3955467922401, 10);
	});

	it('matches the brute-force limits of the Eq. 23 confidence ellipse', () => {
		expect(res.coversPole).toBe(false);
		expect(res.fCrit).toBeCloseTo(4.45897010752451, 10);
		expect(res.amplitudeCI[0]).toBeCloseTo(2.06983817212613, 9);
		expect(res.amplitudeCI[1]).toBeCloseTo(3.4101019236637, 9);
		expect(res.acrophaseCI[0]).toBeCloseTo(13.3169968980001, 9);
		expect(res.acrophaseCI[1]).toBeCloseTo(16.129218572157, 9);
	});

	it('the tangent formula reproduces cosinor2 when given its (t-based) ellipse', () => {
		// cosinor2 0.2.1 does not use the Eq. 23 ellipse for its acrophase limits: it puts
		// t(k-1)^2 S / k in the same tangent formula (fit$conf.ints[, "Acrophase"] minus the
		// acrophase: 0.24437335625495 and -0.284358887983632 rad in its mirrored convention).
		// S from R: cov(X) = [0.951088051886877, -0.343262247201092; ., 0.496102064069828].
		const t2k = tQuantile(0.975, 9) ** 2 / 10;
		const tan = ellipsePoleTangents(
			res.beta,
			res.gamma,
			t2k * 0.951088051886877,
			t2k * -0.343262247201092,
			t2k * 0.496102064069828
		);
		// cosinor2's angle runs the other way (y = M + A cos(wt + phi)), so its upper offset is
		// minus our lower one.
		expect(tan.high).toBeCloseTo(0.284358887983632, 10);
		expect(tan.low).toBeCloseTo(-0.24437335625495, 10);
	});
});

describe('populationCosinor: hand-checkable cases', () => {
	it('four vectors placed symmetrically about (2, 0): F and the limits by hand', () => {
		// (beta, gamma) = (2 +/- 1, 0) and (2, +/- 1): mean (2, 0), s_b^2 = s_g^2 = 2/3, r = 0.
		// F = [4*2 / (2*3)] * [4 / (2/3)] = 8.
		const pts = [
			[3, 0],
			[1, 0],
			[2, 1],
			[2, -1]
		];
		const amplitude = pts.map(([b, g]) => Math.hypot(b, g));
		const acrophase = pts.map(([b, g]) => Math.atan2(g, b));
		const res = populationCosinor({ amplitude, acrophase }, { unit: 'radians', alpha: 0.05 });
		expect(res.k).toBe(4);
		expect(res.amplitude).toBeCloseTo(2, 12);
		expect(res.acrophase).toBeCloseTo(0, 12);
		expect(res.r).toBeCloseTo(0, 12);
		expect(res.F).toBeCloseTo(8, 10);
		// Upper tail of F(2, 2) is 1 / (1 + F).
		expect(res.pValue).toBeCloseTo(1 / 9, 10);
		// F_0.95(2, 2) = 19 > 8: the ellipse (a circle here) covers the pole.
		expect(res.fCrit).toBeCloseTo(19, 9);
		expect(res.coversPole).toBe(true);
		expect(res.amplitudeCI[0]).toBeNaN();
		expect(res.acrophaseCI[0]).toBeNaN();
		expect(res.acrophaseCI[1]).toBeNaN();
		// The circle has radius^2 = c2 * 2/3 = [2*3*19/(4*2)] * 2/3 = 9.5; farthest point 2 + sqrt(9.5).
		expect(res.amplitudeCI[1]).toBeCloseTo(2 + Math.sqrt(9.5), 9);
		// No MESOR column: MESOR outputs are blank, nothing else is affected.
		expect(res.hasMesor).toBe(false);
		expect(res.mesor).toBeNaN();
	});

	it('a circular ellipse clear of the pole: limits are A -/+ rho and asin(rho / A)', () => {
		// Same shape, pushed out to a mean of (20, 0) at alpha = 0.5:
		// F_0.5(2, 2) = (2/2)(0.5^-1 - 1) = 1, rho^2 = [2*3*1/(4*2)] * 2/3 = 0.5.
		const pts = [
			[21, 0],
			[19, 0],
			[20, 1],
			[20, -1]
		];
		const res = populationCosinor(
			{
				amplitude: pts.map(([b, g]) => Math.hypot(b, g)),
				acrophase: pts.map(([b, g]) => Math.atan2(g, b))
			},
			{ unit: 'radians', alpha: 0.5 }
		);
		const rho = Math.sqrt(0.5);
		expect(res.coversPole).toBe(false);
		expect(res.amplitudeCI[0]).toBeCloseTo(20 - rho, 9);
		expect(res.amplitudeCI[1]).toBeCloseTo(20 + rho, 9);
		expect(res.acrophaseCI[0]).toBeCloseTo(-Math.asin(rho / 20), 10);
		expect(res.acrophaseCI[1]).toBeCloseTo(Math.asin(rho / 20), 10);
	});

	it('all individuals at the same phase: estimates are exact, the test is undefined', () => {
		// Every vector lies on one line through the pole, so S is singular.
		const res = populationCosinor(
			{ mesor: [5, 6, 7, 8], amplitude: [1, 2, 3, 4], acrophase: [6, 6, 6, 6] },
			{ unit: 'hours', period: 24 }
		);
		expect(res.ok).toBe(true);
		expect(res.amplitude).toBeCloseTo(2.5, 12);
		expect(res.acrophase).toBeCloseTo(6, 12);
		expect(res.mesor).toBeCloseTo(6.5, 12);
		expect(res.singular).toBe(true);
		expect(res.F).toBeNaN();
		expect(res.pValue).toBeNaN();
		expect(res.amplitudeCI[0]).toBeNaN();
		expect(res.acrophaseCI[0]).toBeNaN();
	});

	it('phases spread evenly round the cycle: amplitude near zero and a large p', () => {
		const k = 12;
		const amplitude = Array.from({ length: k }, (_, i) => 3 + 0.1 * (i % 3));
		const acrophase = Array.from({ length: k }, (_, i) => (i * 24) / k + 0.3 * (i % 2));
		const res = populationCosinor({ amplitude, acrophase }, { unit: 'hours', period: 24 });
		expect(res.amplitude).toBeLessThan(0.3);
		expect(res.pValue).toBeGreaterThan(0.5);
		expect(res.coversPole).toBe(true);
		expect(res.acrophaseCI[0]).toBeNaN();
	});

	it('k = 3 is the smallest sample: df (2, 1), and k = 2 is refused', () => {
		const res = populationCosinor(
			{ amplitude: [2, 2.5, 3], acrophase: [10, 11, 12.5] },
			{ unit: 'hours', period: 24 }
		);
		expect(POPULATION_COSINOR_MIN_K).toBe(3);
		expect(res.ok).toBe(true);
		expect(res.df2).toBe(1);
		expect(Number.isFinite(res.F)).toBe(true);
		// Upper tail of F(2, 1) is (1 + 2F)^(-1/2).
		expect(res.pValue).toBeCloseTo(Math.pow(1 + 2 * res.F, -0.5), 10);

		const two = populationCosinor({ amplitude: [2, 3], acrophase: [10, 11] }, { unit: 'hours' });
		expect(two.ok).toBe(false);
		expect(two.reason).toBe('tooFew');
		expect(two.k).toBe(2);
	});
});

describe('populationCosinor: units, missing values, periods', () => {
	const base = populationCosinor(
		{ mesor: MESOR, amplitude: AMP, acrophase: ACRO },
		{ unit: 'hours', period: 24 }
	);

	it('hours, radians and degrees give the same rhythm, each in its own unit', () => {
		const rad = populationCosinor(
			{ amplitude: AMP, acrophase: ACRO.map((h) => (h / 24) * 2 * Math.PI) },
			{ unit: 'radians' }
		);
		const deg = populationCosinor(
			{ amplitude: AMP, acrophase: ACRO.map((h) => (h / 24) * 360) },
			{ unit: 'degrees' }
		);
		expect(rad.F).toBeCloseTo(base.F, 9);
		expect(deg.F).toBeCloseTo(base.F, 9);
		expect(rad.acrophase).toBeCloseTo((base.acrophase / 24) * 2 * Math.PI, 10);
		expect(deg.acrophase).toBeCloseTo((base.acrophase / 24) * 360, 9);
		expect(deg.acrophaseCI[0]).toBeCloseTo((base.acrophaseCI[0] / 24) * 360, 8);
		expect(deg.acrophaseCI[1]).toBeCloseTo((base.acrophaseCI[1] / 24) * 360, 8);
	});

	it('negative-angle input (peak as a lag) comes back negative, with the same F', () => {
		// The Halberg convention: acrophase = -360 * peak time / period, in degrees.
		const neg = populationCosinor(
			{ amplitude: AMP, acrophase: ACRO.map((h) => (-h / 24) * 360) },
			{ unit: 'degrees' }
		);
		expect(neg.signedPhase).toBe(true);
		expect(neg.F).toBeCloseTo(base.F, 9);
		expect(neg.amplitude).toBeCloseTo(base.amplitude, 12);
		// -218.68 degrees wraps into (-180, 180]: 141.32.
		expect(neg.acrophase).toBeCloseTo(360 - (base.acrophase / 24) * 360, 9);
	});

	it('clock times either side of midnight average across midnight, not to midday', () => {
		const res = populationCosinor(
			{ amplitude: [1, 1, 1, 1], acrophase: [23, 23.5, 0.5, 1] },
			{ unit: 'hours', period: 24 }
		);
		expect(res.acrophase).toBeCloseTo(0, 10);
		expect(res.acrophaseCI[0]).toBeLessThan(0);
		expect(res.acrophaseCI[1]).toBeGreaterThan(0);
	});

	it('an individual with any missing input is dropped and counted', () => {
		const res = populationCosinor(
			{
				mesor: [...MESOR, 10, null, 11],
				amplitude: [...AMP, NaN, 3, 3],
				acrophase: [...ACRO, 14, 14, '']
			},
			{ unit: 'hours', period: 24 }
		);
		expect(res.nRows).toBe(13);
		expect(res.k).toBe(10);
		expect(res.nDropped).toBe(3);
		expect(res.F).toBeCloseTo(base.F, 12);
	});

	it('a period column sets the cycle length and is checked for agreement', () => {
		const same = populationCosinor(
			{ amplitude: AMP, acrophase: ACRO, period: AMP.map(() => 24) },
			{ unit: 'hours', period: 99 }
		);
		expect(same.periodUsed).toBe(24);
		expect(same.periodsDiffer).toBe(false);
		expect(same.F).toBeCloseTo(base.F, 12);

		const mixed = populationCosinor(
			{ amplitude: AMP, acrophase: ACRO, period: AMP.map((_, i) => (i ? 24 : 25)) },
			{ unit: 'hours' }
		);
		expect(mixed.periodsDiffer).toBe(true);
		expect(mixed.periodMin).toBe(24);
		expect(mixed.periodMax).toBe(25);
	});
});

describe('ellipse helpers', () => {
	it('fUpperQuantile2 inverts the F(2, df2) upper tail', () => {
		// qf(0.95, 2, 8) in R: 4.45897010752451; qf(0.99, 2, 20): 5.84893192461113
		expect(fUpperQuantile2(0.05, 8)).toBeCloseTo(4.45897010752451, 10);
		expect(fUpperQuantile2(0.01, 20)).toBeCloseTo(5.84893192461113, 10);
	});

	it('distances are never inside the radial projection A -/+ sqrt(W_along)', () => {
		// A tilted ellipse centred at (3, 1).
		const d = ellipsePoleDistances(3, 1, 1.2, 0.5, 0.4);
		const amp = Math.hypot(3, 1);
		const wAlong = (9 * 1.2 + 2 * 3 * 0.5 + 0.4) / 10;
		expect(d.min).toBeGreaterThanOrEqual(amp - Math.sqrt(wAlong) - 1e-12);
		expect(d.max).toBeGreaterThanOrEqual(amp + Math.sqrt(wAlong) - 1e-12);
		expect(d.min).toBeLessThan(amp);
	});

	it('tangents stay correct when the ellipse reaches behind the pole', () => {
		// Long thin ellipse along axis 2, centre (1, 0): half-axes 0.5 (x) and 5 (y).
		// Tangent rays from the pole: slopes +/- sqrt(25 / (1 - 0.25)) by the same formula.
		const t = ellipsePoleTangents(1, 0, 0.25, 0, 25);
		expect(Math.tan(t.high)).toBeCloseTo(Math.sqrt(25 / 0.75), 9);
		expect(t.low).toBeCloseTo(-t.high, 12);
		// Tilted so it passes beside the pole and behind it: one ray is past a quarter turn.
		const w = { a: 0.3, b: 1.1, c: 5 };
		const tilted = ellipsePoleTangents(1, 0, w.a, w.b, w.c);
		expect(1 - w.a).toBeGreaterThan(0);
		expect(tilted.high).toBeGreaterThan(0);
		expect(tilted.low).toBeLessThan(0);
		// Each ray's unit normal n satisfies (n.m)^2 = n' W n.
		for (const d of [tilted.low, tilted.high]) {
			const n1 = -Math.sin(d);
			const n2 = Math.cos(d);
			expect(n1 * n1).toBeCloseTo(w.a * n1 * n1 + 2 * w.b * n1 * n2 + w.c * n2 * n2, 10);
		}
	});
});

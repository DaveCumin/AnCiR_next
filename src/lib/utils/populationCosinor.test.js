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

// cosinor2 reports the acrophase as a negative angle in radians (y = M + A cos(wt + phi)), so its
// limits read as AnCiR hours by h = -phi * period / (2 pi), and its upper limit is our lower one.
const c2Hours = (rad, period) => (-rad * period) / (2 * Math.PI);

describe('populationCosinor: separate limits reproduce cosinor2 0.2.1', () => {
	// Generated 2026-12-01 with R 4.5.2 and cosinor2 0.2.1 (installed to a temporary library),
	// from noise-free raw series so each subject's lm fit returns exactly the given parameters:
	//
	//   library(cosinor2)
	//   run <- function(mesor, amp, acro, period = 24, alpha = 0.05) {
	//     k <- length(amp); time <- seq(0, 46, by = 2)
	//     dat <- t(sapply(1:k, function(i) mesor[i] + amp[i]*cos(2*pi*(time - acro[i])/period)))
	//     fit <- population.cosinor.lm(as.data.frame(dat), time, period, alpha = alpha, plot = FALSE)
	//     list(coef = fit$coefficients, ci = fit$conf.ints, detect = cosinor.detect(fit))
	//   }
	// conf.ints row 1 is cosinor2's upper limit and row 2 its lower; acrophase in radians.
	const sep = (input, opts) =>
		populationCosinor(input, { alpha: 0.05, ...opts, limits: 'separate' });

	it('ten individuals, alpha 0.05 and 0.01', () => {
		// run(MESOR, AMP, ACRO)
		//   Amplitude 2.22959649454078 to 3.17689179108010
		//   Acrophase -4.10110961171707 (lower) and -3.57237736747849 (upper) rad
		const res = sep(
			{ mesor: MESOR, amplitude: AMP, acrophase: ACRO },
			{ unit: 'hours', period: 24 }
		);
		expect(res.limits).toBe('separate');
		expect(res.amplitudeCI[0]).toBeCloseTo(2.22959649454078, 12);
		expect(res.amplitudeCI[1]).toBeCloseTo(3.1768917910801, 12);
		expect(res.acrophaseCI[0]).toBeCloseTo(c2Hours(-3.57237736747849, 24), 11);
		expect(res.acrophaseCI[1]).toBeCloseTo(c2Hours(-4.10110961171707, 24), 11);
		// The MESOR interval and the test do not depend on the kind of limits.
		expect(res.mesorCI[0]).toBeCloseTo(10.18445320775989, 12);
		expect(res.mesorCI[1]).toBeCloseTo(11.39554679224011, 12);
		expect(res.F).toBeCloseTo(92.5504115100866, 9);
		expect(res.amplitudeLowerTruncated).toBe(false);

		// run(MESOR, AMP, ACRO, alpha = 0.01)
		//   MESOR 9.92006597424701 to 11.659934025753; Amplitude 2.0227976261616 to 3.38369065945929
		//   Acrophase -4.23379446323022 (lower) and -3.4788677227329 (upper) rad
		const r01 = sep(
			{ mesor: MESOR, amplitude: AMP, acrophase: ACRO },
			{ unit: 'hours', period: 24, alpha: 0.01 }
		);
		expect(r01.mesorCI[0]).toBeCloseTo(9.92006597424701, 12);
		expect(r01.mesorCI[1]).toBeCloseTo(11.659934025753, 12);
		expect(r01.amplitudeCI[0]).toBeCloseTo(2.0227976261616, 12);
		expect(r01.amplitudeCI[1]).toBeCloseTo(3.38369065945929, 12);
		expect(r01.acrophaseCI[0]).toBeCloseTo(c2Hours(-3.4788677227329, 24), 11);
		expect(r01.acrophaseCI[1]).toBeCloseTo(c2Hours(-4.23379446323022, 24), 11);
	});

	it('twelve individuals whose amplitude and acrophase rise together, period 12 h', () => {
		// run(c(5.1, 4.8, 6.0, 5.5, 4.2, 5.9, 6.3, 4.9, 5.2, 5.7, 4.6, 6.1),
		//     c(1.2, 2.5, 1.8, 3.1, 0.9, 2.2, 2.9, 1.5, 3.4, 2.0, 1.1, 2.7),
		//     c(2.0, 3.1, 2.5, 3.6, 1.7, 2.9, 3.4, 2.3, 3.9, 2.7, 1.9, 3.3), period = 12)
		//   MESOR 5.35833333333334 (4.93822135646682 to 5.77844531019985)
		//   Amplitude 1.9962239641119 (1.46076664204956 to 2.53168128617425)
		//   Acrophase -1.590031815244 rad (-1.7673916732112 lower, -1.30570580718357 upper)
		//   F 143.047652537099, p 4.39382134116011e-08
		const res = sep(
			{
				mesor: [5.1, 4.8, 6.0, 5.5, 4.2, 5.9, 6.3, 4.9, 5.2, 5.7, 4.6, 6.1],
				amplitude: [1.2, 2.5, 1.8, 3.1, 0.9, 2.2, 2.9, 1.5, 3.4, 2.0, 1.1, 2.7],
				acrophase: [2.0, 3.1, 2.5, 3.6, 1.7, 2.9, 3.4, 2.3, 3.9, 2.7, 1.9, 3.3]
			},
			{ unit: 'hours', period: 12 }
		);
		expect(res.mesor).toBeCloseTo(5.35833333333334, 12);
		expect(res.mesorCI[0]).toBeCloseTo(4.93822135646682, 12);
		expect(res.mesorCI[1]).toBeCloseTo(5.77844531019985, 12);
		expect(res.amplitude).toBeCloseTo(1.9962239641119, 12);
		expect(res.amplitudeCI[0]).toBeCloseTo(1.46076664204956, 12);
		expect(res.amplitudeCI[1]).toBeCloseTo(2.53168128617425, 12);
		expect(res.acrophase).toBeCloseTo(c2Hours(-1.590031815244, 12), 11);
		expect(res.acrophaseCI[0]).toBeCloseTo(c2Hours(-1.30570580718357, 12), 11);
		expect(res.acrophaseCI[1]).toBeCloseTo(c2Hours(-1.7673916732112, 12), 11);
		expect(res.F).toBeCloseTo(143.047652537099, 9);
		expect(res.pValue / 4.39382134116011e-8).toBeCloseTo(1, 9);
	});

	it('k = 3, a tight rhythm: F(2, 1) significant', () => {
		// run(c(5, 6, 7.5), c(4, 4.5, 5), c(10, 10.5, 11))
		//   MESOR 3.04086192697878 to 9.29247140635456; Amplitude 3.22779069979886 to 5.72130154027012
		//   Acrophase -3.00724012043876 (lower) and -2.33699132753785 (upper) rad
		//   F 5081.17807628737 > qf(0.95, 2, 1) = 199.5
		const res = sep(
			{ mesor: [5, 6, 7.5], amplitude: [4, 4.5, 5], acrophase: [10, 10.5, 11] },
			{ unit: 'hours', period: 24 }
		);
		expect(res.k).toBe(3);
		expect(res.df2).toBe(1);
		expect(res.F).toBeCloseTo(5081.17807628737, 6);
		expect(res.coversPole).toBe(false);
		expect(res.mesorCI[0]).toBeCloseTo(3.04086192697878, 11);
		expect(res.mesorCI[1]).toBeCloseTo(9.29247140635456, 11);
		expect(res.amplitudeCI[0]).toBeCloseTo(3.22779069979886, 11);
		expect(res.amplitudeCI[1]).toBeCloseTo(5.72130154027012, 11);
		expect(res.acrophaseCI[0]).toBeCloseTo(c2Hours(-2.33699132753785, 24), 10);
		expect(res.acrophaseCI[1]).toBeCloseTo(c2Hours(-3.00724012043876, 24), 10);
		// Narrower than the joint limits, which at k = 3 are very wide.
		const joint = populationCosinor(
			{ mesor: [5, 6, 7.5], amplitude: [4, 4.5, 5], acrophase: [10, 10.5, 11] },
			{ unit: 'hours', period: 24 }
		);
		expect(joint.limits).toBe('joint');
		expect(res.amplitudeCI[1] - res.amplitudeCI[0]).toBeLessThan(
			joint.amplitudeCI[1] - joint.amplitudeCI[0]
		);
		expect(res.acrophaseCI[1] - res.acrophaseCI[0]).toBeLessThan(
			joint.acrophaseCI[1] - joint.acrophaseCI[0]
		);
	});

	it('the default, and any unknown value, is the joint limits', () => {
		const input = { mesor: MESOR, amplitude: AMP, acrophase: ACRO };
		const def = populationCosinor(input, { unit: 'hours' });
		const odd = populationCosinor(input, { unit: 'hours', limits: 'nonsense' });
		expect(def.limits).toBe('joint');
		expect(odd.limits).toBe('joint');
		expect(def.amplitudeCI[0]).toBeCloseTo(2.06983817212613, 9);
		expect(odd.amplitudeCI).toEqual(def.amplitudeCI);
	});
});

describe('populationCosinor: separate limits, deliberate departures from cosinor2', () => {
	const sep = (input, opts) =>
		populationCosinor(input, { alpha: 0.05, ...opts, limits: 'separate' });

	it('(a) F not significant (k = 3): lower amplitude limit 0, no acrophase limits', () => {
		// run(c(5, 6, 7.5), c(2, 2.5, 3), c(10, 11, 12.5))
		//   Amplitude 1.17874220296299 to 3.64193969135928 (AnCiR reports the lower limit as 0:
		//   a positive lower limit would contradict the non-significant test; David, 2026-12-01)
		//   Acrophase -3.48985132069332 to -1.93905219889759 rad: cosinor2 gives them although
		//   its own cosinor.detect F = 132.738800662129 is below qf(0.95, 2, 1) = 199.5
		//   (p 0.061258963570586).
		const res = sep(
			{ mesor: [5, 6, 7.5], amplitude: [2, 2.5, 3], acrophase: [10, 11, 12.5] },
			{ unit: 'hours', period: 24 }
		);
		expect(res.F).toBeCloseTo(132.738800662129, 8);
		expect(res.pValue).toBeCloseTo(0.061258963570586, 12);
		expect(res.coversPole).toBe(true);
		expect(res.amplitudeCI[0]).toBe(0);
		expect(res.amplitudeLowerZeroByTest).toBe(true);
		expect(res.amplitudeLowerTruncated).toBe(false);
		expect(res.amplitudeCI[1]).toBeCloseTo(3.64193969135928, 11);
		// cosinor2's t-based lower limit, for the record: A - t sqrt(c22) = 1.17874220296299.
		expect(2 * res.amplitude - res.amplitudeCI[1]).toBeCloseTo(1.17874220296299, 11);
		expect(res.acrophaseCI[0]).toBeNaN();
		expect(res.acrophaseCI[1]).toBeNaN();
	});

	it('(a) the same data in joint mode are unchanged: no lower limit', () => {
		const res = populationCosinor(
			{ mesor: [5, 6, 7.5], amplitude: [2, 2.5, 3], acrophase: [10, 11, 12.5] },
			{ alpha: 0.05, unit: 'hours', period: 24 }
		);
		expect(res.amplitudeCI[0]).toBeNaN();
		expect(res.amplitudeLowerZeroByTest).toBe(false);
	});

	it('(b) a lower amplitude limit below zero is reported as 0', () => {
		// run(1:8, c(1.5, 0.8, 2.1, 1.2, 0.6, 1.9, 1.0, 1.4), c(6, 10, 4, 15, 20, 8, 2, 12))
		//   Amplitude -0.150905563672115 to 1.35039367842799; Acrophase NA, NA
		//   F 1.69877992473715 (p 0.260260614222786)
		const res = sep(
			{
				mesor: [1, 2, 3, 4, 5, 6, 7, 8],
				amplitude: [1.5, 0.8, 2.1, 1.2, 0.6, 1.9, 1.0, 1.4],
				acrophase: [6, 10, 4, 15, 20, 8, 2, 12]
			},
			{ unit: 'hours', period: 24 }
		);
		expect(res.F).toBeCloseTo(1.69877992473715, 11);
		expect(res.coversPole).toBe(true);
		expect(res.amplitudeLowerTruncated).toBe(true);
		expect(res.amplitudeLowerZeroByTest).toBe(false);
		expect(res.amplitudeCI[0]).toBe(0);
		expect(res.amplitudeCI[1]).toBeCloseTo(1.35039367842799, 12);
		// cosinor2's untruncated lower limit, for the record: A - t sqrt(c22).
		expect(2 * res.amplitude - res.amplitudeCI[1]).toBeCloseTo(-0.150905563672115, 12);
		expect(res.acrophaseCI[0]).toBeNaN();
	});

	it('(c) F significant but the lower amplitude limit below zero: acrophase limits are given', () => {
		// Ten individuals spread along a line that passes beside the pole.
		// run(rep(10, 10), c(6.81, 4.92, 2.97, 1.81, 1.23, 1.9, 3.06, 4.52, 6.42, 8.4),
		//     c(17.35, 17.79, 18.29, 19.89, 23.59, 1.52, 3.06, 3.46, 3.91, 4.06))
		//   Amplitude 1.52774092642909 (-0.259834045939522 to 3.3153158987977); Acrophase NA, NA
		//   F 1024.77046997469 (p 2.28541991021074e-10)
		// The tangents to the t^2 S / k ellipse by brute force (4,000,001 boundary points):
		//   X <- cbind(amp*cos(2*pi*acro/24), amp*sin(2*pi*acro/24)); m <- colMeans(X); S <- cov(X)
		//   L <- t(chol(qt(0.975, 9)^2 * S / 10)); th <- seq(0, 2*pi, length.out = 4000001)
		//   P <- sweep(t(L %*% rbind(cos(th), sin(th))), 2, m, "+")
		//   phi <- atan2(m[2], m[1]); ang <- (atan2(P[,2], P[,1]) - phi + pi) %% (2*pi) - pi
		//   (phi + range(ang)) * 24/(2*pi)     # -5.5837775327328, 3.51486867898252
		const res = sep(
			{
				amplitude: [6.81, 4.92, 2.97, 1.81, 1.23, 1.9, 3.06, 4.52, 6.42, 8.4],
				acrophase: [17.35, 17.79, 18.29, 19.89, 23.59, 1.52, 3.06, 3.46, 3.91, 4.06]
			},
			{ unit: 'hours', period: 24 }
		);
		expect(res.F).toBeCloseTo(1024.77046997469, 8);
		expect(res.coversPole).toBe(false);
		expect(res.amplitude).toBeCloseTo(1.52774092642909, 12);
		expect(res.amplitudeLowerTruncated).toBe(true);
		expect(res.amplitudeCI[0]).toBe(0);
		expect(res.amplitudeCI[1]).toBeCloseTo(3.3153158987977, 12);
		expect(res.acrophaseCI[0]).toBeCloseTo(-5.5837775327328, 9);
		expect(res.acrophaseCI[1]).toBeCloseTo(3.51486867898252, 9);
	});

	it('the joint limits of the same data: the nearest point of the ellipse is above zero', () => {
		// Not nested: the projection along the mean reaches past the pole, the ellipse does not.
		const res = populationCosinor(
			{
				amplitude: [6.81, 4.92, 2.97, 1.81, 1.23, 1.9, 3.06, 4.52, 6.42, 8.4],
				acrophase: [17.35, 17.79, 18.29, 19.89, 23.59, 1.52, 3.06, 3.46, 3.91, 4.06]
			},
			{ unit: 'hours', period: 24 }
		);
		expect(res.amplitudeLowerTruncated).toBe(false);
		expect(res.amplitudeCI[0]).toBeGreaterThan(0);
		expect(Number.isFinite(res.acrophaseCI[0])).toBe(true);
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

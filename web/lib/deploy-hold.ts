/** What a snapshot says while the deploy link points away from the host checkout; place is its branch and short sha; behind is absent until counted. */
export type DeployHold = { place: string; subject?: string; behind?: number };

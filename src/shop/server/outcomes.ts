// How a queued notice can end without being sent.

// Not to be sent: it ends here, with its reason.
export class Skip extends Error {}
// Waits for a person: retrying alone would change nothing.
export class Hold extends Error {}

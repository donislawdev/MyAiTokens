// The windows that an action needs before it can go on. An action knows no view, so app.ts says how each of them opens.
export const windows = {} as { key: (provider?: string) => void; project: () => void };

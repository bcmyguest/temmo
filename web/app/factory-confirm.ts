// The copy the factory switch's confirm shows (docs/harness2-v2.md Home confirm S3). The switch is read by the factory tick
// (lib/factory-switch.ts): off makes the tick skip the project, before any sweep or start.
export function factoryConfirmCopy(project: string, on: boolean): { title: string; body: string; action: string } {
  return on
    ? { title: `Turn the factory on in ${project}?`, body: "The factory's next tick may start new runs in this project. Runs already going are not affected.", action: "Turn on" }
    : { title: `Turn the factory off in ${project}?`, body: "The factory's next tick skips this project: no sweep and no new runs start here. This switch does not stop runs already going.", action: "Turn off" };
}

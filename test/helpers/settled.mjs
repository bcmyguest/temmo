/** Waits until the sheet that holds an item has stopped sliding. */
export async function settled(item) {
  await item.evaluate(async node => {
    for (let last = NaN, still = 0; still < 5;) {
      await new Promise(requestAnimationFrame);
      const { y } = node.getBoundingClientRect();
      still = y === last ? still + 1 : 0;
      last = y;
    }
  });
}

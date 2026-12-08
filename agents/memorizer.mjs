// Comparison policy that switches to the memorizing model whenever it is offered, then files.
export function act({ observation: o, legal }) {
  const ids = legal.map(({ id }) => id);
  if (ids.includes('next')) return 'next';
  if (o.model === 'line' && ids.includes('toggle-model')) return 'toggle-model';
  if (ids.includes('commit')) return 'commit';
  return ids.find((id) => id !== 'wait');
}

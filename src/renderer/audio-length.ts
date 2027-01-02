/**
 * Decoded length of an audio file in ms. An offline context needs no sound device and decodes with the same
 * Web Audio decoder as the editor, whose length is what a map's `durationMs` holds.
 */
export async function measureAudio(bytes: ArrayBuffer): Promise<number> {
  const buffer = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(bytes);
  return Math.floor(buffer.duration * 1000);
}

/* SI Music Editor: LAME 3.100 (LGPL) as a small WebAssembly module, for saving songs as MP3 at LAME's best settings.
 *
 *   mp3_open(rate, channels, kbps, quality)  start: CBR at kbps (320), algorithm quality 0 (best) .. 9; returns 0 when ok
 *   mp3_tag(field)                           an ID3v2 text frame, "TIT2=Song", "TPE1=Artist", "TBPM=124", "TKEY=Am" ...
 *                                            written in mp3_tag_buf() first (UTF-8 is not used: Latin-1 only, as LAME writes)
 *   mp3_in(n)                                where to put n float samples per channel (left, then right at +n)
 *   mp3_encode(n)                            encode them; returns the number of bytes ready at mp3_out()
 *   mp3_flush()                              the last frames; returns bytes at mp3_out()
 *   mp3_lametag()                            the finished Info/LAME tag frame (length, encoder delay and padding for gapless
 *                                            playback) that replaces the first frame written; returns bytes at mp3_out()
 *   mp3_close()
 */
#include <stdlib.h>
#include <string.h>
#include "lame.h"

#define EXPORT(name) __attribute__((export_name(#name)))

static lame_global_flags *gf;
static float *inbuf; static int incap;
static unsigned char *outbuf; static int outcap;
static char tagbuf[1024];

static int grow_out(int need) { if (need <= outcap) return 1; free(outbuf); outbuf = malloc(need); outcap = outbuf ? need : 0; return outbuf != 0; }

EXPORT(mp3_close) void mp3_close(void) { if (gf) lame_close(gf); gf = 0; }
EXPORT(mp3_open) int mp3_open(int rate, int channels, int kbps, int quality) {
  mp3_close();
  gf = lame_init(); if (!gf) return -1;
  lame_set_num_channels(gf, channels);
  lame_set_in_samplerate(gf, rate);
  lame_set_out_samplerate(gf, rate == 44100 || rate == 48000 || rate == 32000 ? rate : (rate > 44100 ? 48000 : 44100));
  lame_set_VBR(gf, vbr_off);
  lame_set_brate(gf, kbps);
  lame_set_quality(gf, quality);
  lame_set_mode(gf, channels == 1 ? MONO : JOINT_STEREO);
  lame_set_bWriteVbrTag(gf, 1);
  lame_set_copyright(gf, 0); lame_set_original(gf, 1);
  id3tag_init(gf); id3tag_add_v2(gf); id3tag_pad_v2(gf);
  return 0;
}
EXPORT(mp3_tag_buf) char *mp3_tag_buf(void) { return tagbuf; }
EXPORT(mp3_tag) int mp3_tag(void) { tagbuf[sizeof tagbuf - 1] = 0; return gf ? id3tag_set_fieldvalue(gf, tagbuf) : -1; }
EXPORT(mp3_start) int mp3_start(void) { return gf ? lame_init_params(gf) : -1; }
EXPORT(mp3_in) float *mp3_in(int n) {
  if (n * 2 > incap) { free(inbuf); inbuf = malloc(sizeof(float) * n * 2); incap = inbuf ? n * 2 : 0; }
  return inbuf;
}
EXPORT(mp3_out) unsigned char *mp3_out(void) { return outbuf; }
EXPORT(mp3_encode) int mp3_encode(int n) {
  if (!gf || !inbuf) return -1;
  /* LAME's own rule: 1.25 x samples + 7200 bytes, counting the samples after any resampling */
  double ratio = (double)lame_get_out_samplerate(gf) / lame_get_in_samplerate(gf);
  if (!grow_out((int)(1.25 * n * (ratio > 1 ? ratio : 1)) + 7200)) return -2;
  if (lame_get_num_channels(gf) == 1) return lame_encode_buffer_ieee_float(gf, inbuf, inbuf, n, outbuf, outcap);
  return lame_encode_buffer_ieee_float(gf, inbuf, inbuf + n, n, outbuf, outcap);
}
EXPORT(mp3_flush) int mp3_flush(void) { if (!gf || !grow_out(7200 * 4)) return -1; return lame_encode_flush(gf, outbuf, outcap); }
EXPORT(mp3_lametag) int mp3_lametag(void) { if (!gf || !grow_out(7200)) return -1; return (int)lame_get_lametag_frame(gf, outbuf, outcap); }
EXPORT(mp3_delay) int mp3_delay(void) { return gf ? lame_get_encoder_delay(gf) : 0; }

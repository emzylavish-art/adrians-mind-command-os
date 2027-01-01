#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <windows.h>

#define MAX_WAV_BYTES (64U * 1024U * 1024U)
#define MAX_WAV_CHANNELS 8

typedef int transcribe_status;
struct transcribe_session;

__declspec(dllimport) transcribe_status transcribe_init_backends(const char *artifact_dir);
__declspec(dllimport) transcribe_status transcribe_open(const char *path, const void *load_params, const void *session_params, struct transcribe_session **out_session);
__declspec(dllimport) transcribe_status transcribe_run(struct transcribe_session *session, const float *pcm, int n_samples, const void *params);
__declspec(dllimport) const char *transcribe_full_text(const struct transcribe_session *session);
__declspec(dllimport) void transcribe_close(struct transcribe_session *session);
__declspec(dllimport) const char *transcribe_status_string(transcribe_status status);

static int skip_wav_chunk(FILE *file, uint32_t size) {
  uint64_t skip = (uint64_t)size + (uint64_t)(size & 1U);
  while (skip > 0) {
    long step = skip > (uint64_t)LONG_MAX ? LONG_MAX : (long)skip;
    if (fseek(file, step, SEEK_CUR) != 0) return 1;
    skip -= (uint64_t)step;
  }
  return 0;
}

static int read_wav_f32(const char *path, float **out, int *count) {
  FILE *file = fopen(path, "rb");
  unsigned char header[12];
  int fmt_seen = 0;
  int rate = 0;
  int channels = 0;
  int bits = 0;
  unsigned char *pcm = NULL;
  size_t data_size = 0;
  size_t frame_bytes = 0;
  size_t sample_count = 0;
  size_t i;

  if (!file) return 1;
  if (fread(header, 1, 12, file) != 12 ||
      memcmp(header, "RIFF", 4) != 0 ||
      memcmp(header + 8, "WAVE", 4) != 0) {
    fclose(file);
    return 1;
  }
  for (;;) {
    unsigned char chunk[8];
    uint32_t size;
    if (fread(chunk, 1, 8, file) != 8) break;
    size = (uint32_t)chunk[4] |
           ((uint32_t)chunk[5] << 8) |
           ((uint32_t)chunk[6] << 16) |
           ((uint32_t)chunk[7] << 24);
    if (memcmp(chunk, "fmt ", 4) == 0) {
      unsigned char fmt[16];
      if (size < 16U || fread(fmt, 1, 16, file) != 16) {
        free(pcm);
        fclose(file);
        return 1;
      }
      channels = (int)((uint32_t)fmt[2] | ((uint32_t)fmt[3] << 8));
      rate = (int)((uint32_t)fmt[4] | ((uint32_t)fmt[5] << 8) | ((uint32_t)fmt[6] << 16) | ((uint32_t)fmt[7] << 24));
      bits = (int)((uint32_t)fmt[14] | ((uint32_t)fmt[15] << 8));
      fmt_seen = 1;
      if (size > 16U) {
        uint64_t rem = (uint64_t)(size - 16U) + (uint64_t)(size & 1U);
        while (rem > 0) {
          long step = rem > (uint64_t)LONG_MAX ? LONG_MAX : (long)rem;
          if (fseek(file, step, SEEK_CUR) != 0) {
            free(pcm);
            fclose(file);
            return 1;
          }
          rem -= (uint64_t)step;
        }
      }
    } else if (memcmp(chunk, "data", 4) == 0) {
      if (pcm != NULL || size == 0U || size > MAX_WAV_BYTES) {
        free(pcm);
        fclose(file);
        return 1;
      }
      pcm = (unsigned char *)malloc((size_t)size);
      if (!pcm || fread(pcm, 1, (size_t)size, file) != (size_t)size) {
        free(pcm);
        fclose(file);
        return 1;
      }
      data_size = (size_t)size;
      if ((size & 1U) != 0U && fseek(file, 1L, SEEK_CUR) != 0) {
        free(pcm);
        fclose(file);
        return 1;
      }
      if (fmt_seen) break;
    } else {
      if (skip_wav_chunk(file, size) != 0) {
        free(pcm);
        fclose(file);
        return 1;
      }
    }
  }
  fclose(file);

  if (!pcm || !fmt_seen || rate != 16000 || bits != 16 ||
      channels < 1 || channels > MAX_WAV_CHANNELS) {
    free(pcm);
    return 1;
  }
  frame_bytes = (size_t)channels * 2U;
  if (data_size < frame_bytes || (data_size % frame_bytes) != 0U) {
    free(pcm);
    return 1;
  }
  sample_count = data_size / frame_bytes;
  if (sample_count == 0U || sample_count > (size_t)INT_MAX ||
      sample_count > SIZE_MAX / sizeof(float)) {
    free(pcm);
    return 1;
  }
  *out = (float *)malloc(sample_count * sizeof(float));
  if (!*out) {
    free(pcm);
    return 1;
  }
  for (i = 0; i < sample_count; i += 1) {
    size_t offset = i * frame_bytes;
    int16_t value = (int16_t)((uint16_t)pcm[offset] | ((uint16_t)pcm[offset + 1] << 8));
    (*out)[i] = (float)value / 32768.0f;
  }
  free(pcm);
  *count = (int)sample_count;
  return 0;
}

static const char *flag(int argc, char **argv, const char *name) {
  int i;
  for (i = 1; i < argc - 1; i += 1) {
    if (strcmp(argv[i], name) == 0) return argv[i + 1];
  }
  return NULL;
}

int main(int argc, char **argv) {
  const char *model = flag(argc, argv, "-m");
  const char *out_path = flag(argc, argv, "-o");
  const char *wav = NULL;
  char dir[MAX_PATH];
  DWORD dir_len;
  struct transcribe_session *session = NULL;
  float *pcm = NULL;
  int count = 0;
  transcribe_status status;
  const char *text;
  FILE *out;
  int i;
  for (i = 1; i < argc; i += 1) {
    if (argv[i][0] != '-') wav = argv[i];
  }
  if (!model || !out_path || !wav) {
    fprintf(stderr, "Usage: handy-cli -m model -o output.txt input.wav\n");
    return 1;
  }
  dir_len = GetModuleFileNameA(NULL, dir, MAX_PATH);
  if (dir_len == 0 || dir_len >= MAX_PATH) {
    fprintf(stderr, "Failed to resolve executable path.\n");
    return 1;
  }
  for (i = (int)dir_len - 1; i >= 0; i -= 1) {
    if (dir[i] == '\\' || dir[i] == '/') {
      dir[i] = '\0';
      break;
    }
  }
  if (transcribe_init_backends(dir) != 0) {
    fprintf(stderr, "Handy backends did not initialize.\n");
    return 1;
  }
  if (transcribe_open(model, NULL, NULL, &session) != 0 || !session) {
    fprintf(stderr, "Handy model did not open.\n");
    return 1;
  }
  if (read_wav_f32(wav, &pcm, &count) != 0) {
    fprintf(stderr, "Handy expects a 16 kHz 16-bit PCM WAV file.\n");
    transcribe_close(session);
    return 1;
  }
  status = transcribe_run(session, pcm, count, NULL);
  free(pcm);
  if (status != 0) {
    fprintf(stderr, "Handy did not transcribe: %s\n", transcribe_status_string(status));
    transcribe_close(session);
    return 1;
  }
  text = transcribe_full_text(session);
  out = fopen(out_path, "wb");
  if (!out) {
    transcribe_close(session);
    return 1;
  }
  if (text) fputs(text, out);
  fclose(out);
  transcribe_close(session);
  return 0;
}

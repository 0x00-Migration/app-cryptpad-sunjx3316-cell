#include <stdio.h>
int main(void) {
  char line[96];
  if (fgets(line, sizeof(line), stdin) == NULL) return 1;
  return printf("saved %s", line) < 0;
}

// Text from the model and from programs on its way to a terminal. A terminal obeys codes in such text, so there they are
// taken out. Into a file or another program it goes as it is.
import { clean } from "@agent-harness/tui/style/harmless.ts";

export const show = (stream: NodeJS.WriteStream, text: string): void => void stream.write(stream.isTTY ? clean(text) : text);

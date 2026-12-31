// Things worth asking for first, in the same words the terminal offers.

export interface FirstTask {
  label: string;
  about: string;
  /** What is sent as the first message. Empty when the person will type their own. */
  text: string;
}

export function firstTasks(empty: boolean): FirstTask[] {
  if (empty) return [
    { label: "Build something small here", about: "This folder is empty: a tiny program and a test for it", text: "Make a small command line program in this empty folder that prints a greeting, with one test for it. Use whatever language is installed here, and run the test." },
  ];
  return [
    { label: "Show me around this project", about: "Reads the project and changes nothing", text: "Read this project and tell me in a few lines what it is, how it is laid out and how to run it and its tests. Change nothing." },
    { label: "Run the tests and fix what fails", about: "Ends by showing the tests passing", text: "Run this project's tests. If any fail, find the cause, fix it and show the tests passing. If they all pass, say so and suggest one test worth adding." },
    { label: "Find something worth fixing", about: "Tells you what it found before it changes anything", text: "Look through this project for one real bug or rough edge that is small and safe to fix. Tell me what it is before you change anything." },
  ];
}

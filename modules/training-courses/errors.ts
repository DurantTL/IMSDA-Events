export type CourseErrorCode = "FEATURE_OFF" | "COURSE_NOT_FOUND" | "LIMIT_REACHED" | "CONFLICT" | "TARGET_NOT_FOUND";

export class CourseError extends Error {
  constructor(public readonly code: CourseErrorCode, message: string) {
    super(message);
    this.name = "CourseError";
  }
}

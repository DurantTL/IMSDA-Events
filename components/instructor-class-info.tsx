import { HonorCategoryLabel } from "@/components/honor-category-label";
import { RequirementList } from "@/components/honor-requirements";
import type { InstructorClassInfo } from "@/modules/honors/instructor-repository";

/** The class's own limits, above the roster on an instructor's class page. */
export function InstructorClassFacts({ info, enrolled }: { info: InstructorClassInfo; enrolled: number }) {
  return (
    <section className="public-manage-card" aria-labelledby="class-facts-heading">
      <h2 id="class-facts-heading">About this class</h2>
      <ul>
        <li>{enrolled} in this class, room for {info.capacity}</li>
        {info.minimumAge !== null && <li>Ages {info.minimumAge} and up</li>}
        {info.minimumClassLevel && <li>Class level {info.minimumClassLevel} or higher</li>}
        {info.prerequisites.length > 0 && <li>Completed first: <span translate="no">{info.prerequisites.join(", ")}</span></li>}
        {info.requirementNote && <li>{info.requirementNote}</li>}
      </ul>
    </section>
  );
}

/** Each honor the class teaches, with its requirement text and credit, below the roster. */
export function InstructorHonorInfo({ honors }: { honors: InstructorClassInfo["honors"] }) {
  return honors.map((honor) => (
    <section className="public-manage-card" key={honor.id} aria-labelledby={`honor-${honor.id}`}>
      <h2 id={`honor-${honor.id}`}><span translate="no">{honor.name}</span> requirements</h2>
      {(honor.category || honor.skillLevel) && (
        <p>
          {honor.category && <HonorCategoryLabel category={honor.category} />}
          {honor.skillLevel ? ` Skill level ${honor.skillLevel}` : ""}
        </p>
      )}
      {honor.description && <p>{honor.description}</p>}
      {honor.requirements
        ? <RequirementList sections={honor.requirements.sections} credit={honor.requirements.credit} />
        : <p className="public-manage-empty">The requirement text for this honor hasn&apos;t been added yet. Ask the conference office for a copy.</p>}
    </section>
  ));
}

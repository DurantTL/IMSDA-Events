"use client";

import { Plus, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { communityPollMaxOptions, communityPollMinOptions, communityPollOptionMaxLength } from "@/modules/community/domain";
import styles from "./community-poll.module.css";

export type CommunityPollData = {
  options: Array<{ id: string; text: string; votes: number | null }>;
  totalVotes: number | null;
  myOptionId: string | null;
};

/** The options of a new poll, under the post text that is its question. */
export function CommunityPollFields({ options, onChange }: { options: string[]; onChange: (options: string[]) => void }) {
  // A removed field takes its button with it, so focus is moved on: to the field before, else to "Add option".
  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  const add = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<number | null>(null);
  useEffect(() => {
    const removed = focusNext.current;
    if (removed === null) return;
    focusNext.current = null;
    if (removed > 0) inputs.current[removed - 1]?.focus();
    else add.current?.focus();
  }, [options.length]);
  return (
    <fieldset className={styles.fields}>
      <legend>Poll options (your post is the question)</legend>
      {options.map((option, index) => (
        <div className={styles.field} key={index}>
          <input
            aria-label={`Option ${index + 1}`}
            maxLength={communityPollOptionMaxLength}
            onChange={(event) => onChange(options.map((value, at) => at === index ? event.target.value : value))}
            placeholder={`Option ${index + 1}`}
            ref={(node) => { inputs.current[index] = node; }}
            required
            type="text"
            value={option}
          />
          {options.length > communityPollMinOptions && (
            <button aria-label={`Remove option ${index + 1}`} className={`secondary-button ${styles.remove}`} onClick={() => { focusNext.current = index; onChange(options.filter((_, at) => at !== index)); }} type="button">
              <X size={18} aria-hidden="true" />
            </button>
          )}
        </div>
      ))}
      {options.length < communityPollMaxOptions && (
        <button className={`secondary-button ${styles.add}`} onClick={() => onChange([...options, ""])} ref={add} type="button">
          <Plus size={16} aria-hidden="true" /> Add option
        </button>
      )}
    </fieldset>
  );
}

/**
 * A poll's choices. With `onVote` each is a button (the chosen one pressed); counts and percentages appear only when the
 * server sent them.
 */
export function CommunityPoll({ poll, question, onVote, pending }: {
  poll: CommunityPollData;
  question: string;
  onVote?: (optionId: string | null) => void;
  pending: boolean;
}) {
  const total = poll.totalVotes;
  const group = useRef<HTMLDivElement>(null);
  return (
    <div aria-label={`Poll: ${question.slice(0, 120)}`} className={styles.poll} ref={group} role="group" tabIndex={-1}>
      <ul>
        {poll.options.map((option) => {
          const mine = poll.myOptionId === option.id;
          const percent = total && option.votes !== null ? Math.round((option.votes / total) * 100) : 0;
          const content = (
            <>
              {option.votes !== null && <span aria-hidden="true" className={styles.bar} style={{ width: `${percent}%` }} />}
              <span className={styles.text}>{option.text}{mine && <span className={styles.mine}>Your vote</span>}</span>
              {option.votes !== null && <span className={styles.result}>{`${percent}% · ${option.votes} ${option.votes === 1 ? "vote" : "votes"}`}</span>}
            </>
          );
          const className = mine ? `${styles.option} ${styles.chosen}` : styles.option;
          return (
            <li key={option.id}>
              {onVote ? (
                <button aria-disabled={pending} aria-pressed={mine} className={className} onClick={() => onVote(option.id)} type="button">{content}</button>
              ) : <div className={className}>{content}</div>}
            </li>
          );
        })}
      </ul>
      <div className={styles.foot}>
        <p role="status">
          {total === null
            ? onVote ? "Vote to see the results." : "Results are shown after voting."
            : `${total} ${total === 1 ? "vote" : "votes"}${onVote && poll.myOptionId ? ". Choose another option to change your vote." : ""}`}
        </p>
        {onVote && poll.myOptionId && (
          <button aria-disabled={pending} className={`secondary-button ${styles.add}`} onClick={() => { group.current?.focus(); onVote(null); }} type="button">Remove my vote</button>
        )}
      </div>
    </div>
  );
}

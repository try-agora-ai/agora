import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { portraitImages } from "@/testing/portrait-images.ts";
import { PeopleGroup } from "./people-group.tsx";

const person = (n: number, name: string) => ({ userId: `user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b${n}`, name });
const agent = (n: number, name: string) => ({ agentId: `agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3a${n}`, name });
const PEOPLE = [
  person(1, "Ada Lovelace"),
  person(2, "Bea Souza"),
  person(3, "Cy Prado"),
  person(4, "Dan Reis"),
  person(5, "Eve Lima"),
  person(6, "Fay Dias"),
  person(7, "Gil Melo"),
];
const ATLAS = agent(1, "Atlas");
const IRIS = agent(2, "Iris");

const group = (name: string) => screen.getByRole("button", { name });
const faces = (button: HTMLElement) =>
  [...button.querySelectorAll("[data-slot=avatar]")].map((face) => [face.getAttribute("data-kind"), face.textContent]);

// fails if: the group of a Room under the limit leaves someone out, shows an excess, or names it without the count
it("Who=Room under the limit shows everyone, the agents first, named by how many people and agents", () => {
  render(<PeopleGroup who="room" people={PEOPLE.slice(0, 3)} agents={[ATLAS]} onOpen={() => undefined} />);

  const button = group("3 people and 1 agent in this Room");
  expect(faces(button)).toEqual([
    ["agent", "AT"],
    ["person", "AL"],
    ["person", "BS"],
    ["person", "CP"],
  ]);
  expect(button.textContent).not.toContain("+");
});

// fails if: a crowded Room grows past five faces, hides its agents behind the people, or miscounts the excess
it("Who=Room over the limit shows five faces, the agents first, and the rest as +n", () => {
  render(<PeopleGroup who="room" people={PEOPLE} agents={[ATLAS, IRIS]} onOpen={() => undefined} />);

  const button = group("7 people and 2 agents in this Room");
  expect(faces(button)).toEqual([
    ["agent", "AT"],
    ["agent", "IR"],
    ["person", "AL"],
    ["person", "BS"],
    ["person", "CP"],
  ]);
  expect(button).toHaveTextContent(/\+4$/);
});

// fails if: a Room of one person or without agents is counted in the plural or names agents it does not have
it("Who=Room names one person in the singular and leaves out agents it does not have", () => {
  render(<PeopleGroup who="room" people={PEOPLE.slice(0, 1)} agents={[]} onOpen={() => undefined} />);

  expect(faces(group("1 person in this Room"))).toEqual([["person", "AL"]]);
});

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The Tab order of the page: with no positive `tabindex` (asserted below), it is the document order of the elements
 * that take the focus. jsdom does not move the focus on Tab, so the test reads the order the browser follows.
 */
const tabOrder = () => [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tabIndex >= 0);

// fails if: the group is left out of the Tab order, cannot be opened from the keyboard, or does not reach the Members panel
it("Who=Room is a button in the Tab order: reached by Tab and pressed, it opens what it was given", () => {
  const opened: string[] = [];
  render(
    <>
      <button type="button">Before</button>
      <PeopleGroup who="room" people={PEOPLE.slice(0, 2)} agents={[]} onOpen={() => opened.push("members")} />
      <button type="button">After</button>
    </>,
  );

  const button = group("2 people in this Room");
  const order = tabOrder();
  expect(order.filter((el) => el.tabIndex > 0)).toEqual([]);
  expect(order.map((el) => el.getAttribute("aria-label") ?? el.textContent)).toEqual([
    "Before",
    "2 people in this Room",
    "After",
  ]);
  button.focus();
  expect(button).toHaveFocus();
  fireEvent.click(button);
  expect(opened).toEqual(["members"]);
});

// fails if: the online group of the header stops naming each face and the excess, or shows past three faces
it("Who=Online lists up to three faces by name and how many more are online", () => {
  render(<PeopleGroup who="online" people={PEOPLE.slice(0, 5)} />);

  const list = screen.getByRole("list", { name: "Online" });
  expect([...list.querySelectorAll("li")].map((item) => item.getAttribute("aria-label"))).toEqual([
    "Ada Lovelace",
    "Bea Souza",
    "Cy Prado",
    "2 more online",
  ]);
  expect(screen.getAllByRole("img", { name: "Online" })).toHaveLength(3);
});

// fails if: the header shows an empty group while nobody else has the Room open
it("Who=Online shows nothing while nobody else is there", () => {
  const { container } = render(<PeopleGroup who="online" people={[]} />);

  expect(container).toBeEmptyDOMElement();
});

// fails if: who is online, or a face of the Room's group, keeps the initials though the person has a photo (ADR-0137)
it.each(["online", "room"] as const)("Who=%s shows a person's photo, and the initials without one", async (who) => {
  portraitImages();
  const bea = { ...person(2, "Bea Souza"), photoVersion: "7" };
  const ada = { ...person(1, "Ada Lovelace"), photoVersion: null };
  render(
    who === "online" ? (
      <PeopleGroup who="online" people={[bea, ada]} onOpen={() => undefined} />
    ) : (
      <PeopleGroup who="room" people={[bea, ada]} agents={[]} onOpen={() => undefined} />
    ),
  );

  const photos = await screen.findAllByRole("presentation");
  expect(photos.map((photo) => photo.getAttribute("src"))).toEqual([`/api/people/${bea.userId}/photo?v=7`]);
  expect(screen.getByText("AL")).toBeInTheDocument();
});

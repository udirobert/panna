import type { Metadata } from "next";
import Kickoff from "../../components/Kickoff";

export const metadata: Metadata = {
  title: "Who stopped the Invincibles? | Panna",
  description:
    "Historical replay of Arsenal v Fulham, Highbury 30 Nov 2003 — two saves in four seconds, investigated over real StatsBomb open data.",
};

export default function Page() {
  return <Kickoff mode="investigate" />;
}

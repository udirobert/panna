import type { Metadata } from "next";
import Kickoff from "../../components/Kickoff";

export const metadata: Metadata = {
  title: "Panna — Kickoff replay: Investigate",
  description:
    "Historical replay of Arsenal v Fulham, Highbury 2003. Local evidence check over StatsBomb open data.",
};

export default function Page() {
  return <Kickoff mode="investigate" />;
}

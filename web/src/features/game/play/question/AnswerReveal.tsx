import { ChoiceMedia } from "./ChoiceMedia";
import { questionStyles, questionContentLayout } from "./questionStyles";
import { Trans, useTranslation } from "react-i18next";
import { PlayerName } from "../PlayerName";
import { ReportQuestionButton } from "@/features/stats/QuestionReporting";
import { findPlayer, pointPicture, myRole } from "@/game/selectors";
import { parsePointAnswer } from "@/game/pointAnswer";
import { useGame, useSession } from "../../GameContext";
import { ContentStage } from "../ContentStage";
import { PointResults } from "./PointResults";
import { QuestionBody } from "./QuestionBody";
import { allPlayRevealText } from "../allPlayRevealText";
import { RevealResult } from "./RevealResult";
import type { GameSession } from "@/game/reducer";
import type { AnsweredPlayer } from "@/game/protocol";
import type { TranslateAction } from "../dock/actionDockModel";

/** The reveal is the first time all submitted points may be shown together. */
function pointMarkers(session: GameSession, result: AnsweredPlayer | null, t: TranslateAction) {
  const s = session.state;
  const answers = s.finalRoundData
    ? s.finalRoundData.answers.map((entry) => ({
        id: entry.playerId,
        answer: entry.answer,
        correct: entry.isCorrect,
      }))
    : s.allPlay
      ? s.allPlay.entries.map((entry) => ({
          id: entry.playerId,
          answer: entry.answer,
          correct: entry.isCorrect,
        }))
      : (s.answeredPlayers?.length ? s.answeredPlayers : result ? [result] : []).map((entry) => ({
          id: entry.player,
          answer: entry.answerText,
          correct: entry.answerType === "skip" ? null : entry.answerType === "correct",
        }));
  return answers.flatMap(({ id, answer, correct }) => {
    const spot = answer ? parsePointAnswer(answer) : null;
    return spot
      ? [
          {
            ...spot,
            id,
            name: findPlayer(session, id)?.meta.username ?? `${t("roles.player")} ${id}`,
            correct: correct ?? null,
          },
        ]
      : [];
  });
}

export function AnswerReveal() {
  const { t } = useTranslation();
  const session = useSession();
  const { myId } = useGame();
  const s = session.state;
  const fullQuestion = s.finalRoundData?.questionData?.question ?? s.currentQuestion;
  const showman = myRole(session, myId) === "showman";
  const content = session.content;
  const data = s.answerShowData;
  const allPlaySummary = allPlayRevealText(session, t);
  const result =
    allPlaySummary == null
      ? (data?.answerResult ?? (s.answeredPlayers ?? []).at(-1) ?? null)
      : null;
  const answerText = data?.answerText ?? s.currentQuestion?.answerText ?? null;
  const pointImage = data?.answerPointImage ?? pointPicture(s.currentQuestion);
  const markers = pointMarkers(session, result, t);
  const credits = revealCredits(data, t);
  const timed = content?.kind === "answer";
  if (data?.answerPoint && pointImage && !timed && !data.answerExplanation)
    return (
      <div className={`${questionContentLayout} oq-pop`} data-testid="answer-reveal">
        <PointResults
          src={pointImage}
          target={data.answerPoint}
          radius={data.answerDeviation}
          markers={markers}
        />
      </div>
    );
  const label = t("reveal.answer");
  const textLength = (answerText?.length ?? 0) + (result?.answerText?.length ?? 0);
  const text = (
    <>
      <RevealedText
        answerText={answerText ?? data?.correctChoice?.text ?? null}
        rightAnswers={data?.rightAnswers}
        result={result}
      />
      {data?.answerExplanation && (
        <p className="m-0 text-center text-soft" data-testid="answer-explanation">
          {data.answerExplanation}
        </p>
      )}
      {(timed || data?.answerExplanation) && data?.answerPoint && pointImage && (
        <PointResults
          src={pointImage}
          target={data.answerPoint}
          radius={data.answerDeviation}
          markers={markers}
          compact
        />
      )}
    </>
  );
  const footer = <RevealFooter credits={credits} />;
  return (
    <div className={`${questionContentLayout} oq-pop`} data-testid="answer-reveal">
      {content?.kind === "answer" ? (
        <ContentStage
          content={content}
          files={data?.answerFiles ?? []}
          textItems={
            showman
              ? (fullQuestion?.answerTextItems ?? data?.answerTextItems)
              : data?.answerTextItems
          }
          textOrder={null}
          paused={s.isPaused}
          label={label}
          caption={text}
          captionLength={textLength}
          footer={footer}
        />
      ) : (
        <QuestionBody
          label={label}
          textLength={textLength}
          text={text}
          footer={footer}
          media={
            data?.correctChoice?.file ? (
              <ChoiceMedia
                file={data.correctChoice.file}
                label={answerText ?? label}
                paused={s.isPaused}
              />
            ) : data?.correctChoiceImage ? (
              <img
                src={data.correctChoiceImage}
                alt={label}
                className="min-h-0 w-full flex-1 rounded-md object-contain"
              />
            ) : undefined
          }
        />
      )}
    </div>
  );
}

function RevealFooter({ credits }: { credits: string }) {
  const { store } = useGame();
  const { state } = useSession();
  const questionId = store ? undefined : state.currentQuestion?.id;
  if (!credits && questionId == null) return null;
  return (
    <footer className="reveal-footer">
      {credits && (
        <p className="reveal-credits" data-testid="answer-credits">
          {credits}
        </p>
      )}
      {questionId != null && (
        <div className="ml-auto shrink-0">
          <ReportQuestionButton questionId={questionId} />
        </div>
      )}
    </footer>
  );
}

function revealCredits(data: GameSession["state"]["answerShowData"], t: TranslateAction) {
  return [
    data?.authors?.length ? t("reveal.authors", { names: data.authors.join(", ") }) : null,
    data?.sources?.length ? t("reveal.sources", { list: data.sources.join(", ") }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function RevealedText({
  answerText,
  rightAnswers,
  result,
}: {
  answerText: string | null;
  rightAnswers?: string[] | null;
  result: AnsweredPlayer | null;
}) {
  const { t } = useTranslation();
  const session = useSession();
  const respondent = result ? findPlayer(session, result.player) : undefined;
  const name = respondent?.meta.username ?? t("roles.player");
  // Only the locale template should be parsed by Trans. Keep answers in React children.
  return (
    <>
      {answerText && <p className={questionStyles.revealedAnswer}>{answerText}</p>}
      {!!rightAnswers?.length && (
        <p className="m-0 text-center text-soft [overflow-wrap:anywhere]">
          <Trans
            i18nKey="reveal.alsoRight"
            components={{
              answers: <span className="text-success/75">{rightAnswers.join(" · ")}</span>,
            }}
          />
        </p>
      )}
      {session.state.currentRound?.type !== "final" && (
        <p
          className="m-0 text-center text-lg text-soft [overflow-wrap:anywhere] 3xl:text-2xl"
          data-testid="reveal-result"
        >
          <RevealResult result={result} />
        </p>
      )}
      {result?.answerText && (
        <p
          className="m-0 text-center text-soft [overflow-wrap:anywhere]"
          data-testid="submitted-answer"
        >
          <Trans
            i18nKey="reveal.submitted"
            components={{
              player: <PlayerName title={name}>{name}</PlayerName>,
              answer: <span>{result.answerText}</span>,
            }}
          />
        </p>
      )}
    </>
  );
}

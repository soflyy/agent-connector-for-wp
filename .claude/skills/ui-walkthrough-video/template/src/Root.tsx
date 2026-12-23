import React from "react";
import { Composition, Still } from "remotion";
import compiled from "./compiled.json";
import { Poster } from "./Poster";
import { Video } from "./Video";

export const Root: React.FC = () => (
  <>
    {Object.entries(compiled as Record<string, any>).map(([name, c]) => (
      <React.Fragment key={name}>
        <Composition id={name} component={Video} durationInFrames={c.total} fps={30} width={1920} height={1080} defaultProps={{ name, c }} />
        {c.board.poster ? <Still id={`${name}-poster`} component={Poster} width={1920} height={1080} defaultProps={{ name, c }} /> : null}
      </React.Fragment>
    ))}
  </>
);

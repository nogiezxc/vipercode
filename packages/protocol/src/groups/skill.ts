import { Skill } from "@opencode/schema/skill"
// Subpath import: the wire schema must not pull the 2.5 MB catalog into the protocol graph.
import { Detection, DetectInput } from "@opencode/skills/schema"
import { Location } from "@opencode/schema/location"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { ServiceUnavailableError } from "../errors.js"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

export const SkillGroup = HttpApiGroup.make("server.skill")
  .add(
    HttpApiEndpoint.get("skill.list", "/api/skill", {
      query: LocationQuery,
      success: Location.response(Schema.Array(Skill.Info)),
      // The registry is plugin-owned, so the route may have to wait for activation.
      error: ServiceUnavailableError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "skill.list",
          summary: "List skills",
          description: "Retrieve currently registered skills.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("skill.detect", "/api/skill/detect", {
      query: LocationQuery,
      payload: DetectInput,
      success: Location.response(Schema.Array(Detection)),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "skill.detect",
          summary: "Detect skills",
          description:
            "Rank embedded skills against a prompt and the project's own files. Deterministic: only catalog skills are returned, so the result can be shown as a picker without the model naming a skill that does not exist.",
        }),
      ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "skill",
      description: "Experimental skill routes.",
    }),
  )

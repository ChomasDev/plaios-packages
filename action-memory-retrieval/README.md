# @plaios/action-memory-retrieval

Lets the agent issue focused follow-up queries against the active graph-memory capability. Results preserve dates, graph scoring metadata, and provenance links to the input message when supported by the memory provider.

The host supplies the authenticated user ID. Guests, anonymous sessions and requests that supply their own identity as an argument cannot read memory. Only the current user's semantic, episodic and procedural entries can appear in the results. A provenance link requires the matching user, channel, session and input message in chat history.

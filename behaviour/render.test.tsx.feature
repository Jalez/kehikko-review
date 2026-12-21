Feature: Review render

  @UC-REVIEW-1
  Scenario: I select several changes
    When I select several changes
    Then I can choose which one to review

  @UC-REVIEW-2
  Scenario: I open the whole change
    When I open the whole change
    Then I see the files and points under their lines

  @UC-REVIEW-3
  Scenario: I open a change the tracker cannot read
    When I open a change the tracker cannot read
    Then I see the reason and a retry control

  @UC-REVIEW-4
  Scenario: I press a code reference
    When I press a code reference
    Then the host receives the location to show

  @UC-REVIEW-5
  Scenario: I ask to comment from another view
    When I ask to comment from another view
    Then the saved point targets that location

  @UC-REVIEW-6
  Scenario: I select a line and extend the range
    When I select a line and extend the range
    Then the new point covers both lines

  @UC-REVIEW-7
  Scenario: I inspect an agent suggestion
    When I inspect an agent suggestion
    Then I can approve it

  @UC-REVIEW-8
  Scenario: I decline a point
    When I decline a point
    Then it leaves the diff and I can undo

  @UC-REVIEW-9
  Scenario: I enable automatic approval
    When I enable automatic approval
    Then agent points are kept automatically

  @UC-REVIEW-10
  Scenario: I edit a point
    When I edit a point
    Then the new wording replaces the old

  @UC-REVIEW-11
  Scenario: I open screenshot evidence
    When I open screenshot evidence
    Then I can inspect the full picture

  @UC-REVIEW-12
  Scenario: I draft a thread reply
    When I draft a thread reply
    Then it accompanies the review

  @UC-REVIEW-13
  Scenario: I approve an agent reply
    When I approve an agent reply
    Then it can be sent with the review

  @UC-REVIEW-14
  Scenario: I send a review
    When I send a review
    Then only confirmation posts the previewed content

  @UC-REVIEW-15
  Scenario: I reload while writing a point
    When I reload while writing a point
    Then my words return at the same place

  @UC-REVIEW-16
  Scenario: I inspect a review run
    When I inspect a review run
    Then I see severity and supporting evidence

  @UC-REVIEW-17
  Scenario: I read a proposed summary
    When I read a proposed summary
    Then my own summary remains alongside it

  @UC-REVIEW-18
  Scenario: I switch to Before / after
    When I switch to Before / after
    Then I see the paired pictures

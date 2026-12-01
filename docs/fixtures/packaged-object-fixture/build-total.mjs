// Writes total-app/: ORG-BUILT metadata on the PACKAGE field dlrs__LookupParent__c.dlrs__Total__c, so Field Cleaner
// has rows it can remove next to the package's own read-only rows (owner 2026-12-01: "can we also put something on
// the field that can be removed. maybe a lot of them").
//   node build-total.mjs
//   sf project deploy start -o npc --source-dir total-app --test-level NoTestRun
// Redeploy after a Field Cleaner write test to put the references back. Everything is named SFTK_Tot_*; nothing
// here can refuse a save (the rules ask for a total below minus a million) and the flows only assign a variable.
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), 'total-app', 'main', 'default');
const OBJ = 'dlrs__LookupParent__c', FIELD = 'dlrs__Total__c';
const HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n';
const put = (path, xml) => { const p = join(ROOT, path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, HEAD + xml.trim() + '\n'); };
rmSync(join(ROOT, '..', '..'), { recursive: true, force: true });

const N = ['A', 'B', 'C', 'D', 'E', 'F'];

// 6 validation rules (active, never true)
N.forEach((n, i) => put(`objects/${OBJ}/validationRules/SFTK_Tot_Rule_${n}.validationRule-meta.xml`, `
<ValidationRule xmlns="http://soap.sforce.com/2006/04/metadata">
    <fullName>SFTK_Tot_Rule_${n}</fullName>
    <active>true</active>
    <description>Admin Toolkit fixture: an org-built rule on a PACKAGE field. Never true. Safe to delete.</description>
    <errorConditionFormula>${i % 2 ? `AND(NOT(ISBLANK(${FIELD})), ${FIELD} &lt; -${i + 1}000000)` : `${FIELD} &lt; -${i + 1}000000`}</errorConditionFormula>
    ${i === 0 ? `<errorDisplayField>${FIELD}</errorDisplayField>` : ''}
    <errorMessage>SFTK fixture rule ${n}: the total is far below zero.</errorMessage>
</ValidationRule>`));

// 4 formula fields
[['Double', `${FIELD} * 2`, 'Number'], ['Half', `${FIELD} / 2`, 'Number'], ['Plus_Tax', `${FIELD} * 1.17`, 'Number'], ['Is_Big', `IF(${FIELD} &gt; 1000, "big", "small")`, 'Text']]
  .forEach(([n, f, t]) => put(`objects/${OBJ}/fields/SFTK_Tot_${n}__c.field-meta.xml`, `
<CustomField xmlns="http://soap.sforce.com/2006/04/metadata">
    <fullName>SFTK_Tot_${n}__c</fullName>
    <description>Admin Toolkit fixture: a formula that reads the PACKAGE field ${FIELD}. Safe to delete.</description>
    <externalId>false</externalId>
    <formula>${f}</formula>
    <label>SFTK Tot ${n.replace(/_/g, ' ')}</label>
    ${t === 'Number' ? '<precision>18</precision>\n    <scale>2</scale>' : ''}
    <required>false</required>
    <type>${t}</type>
    <unique>false</unique>
</CustomField>`));

// 6 list views: a column, and for half of them a filter too
N.forEach((n, i) => put(`objects/${OBJ}/listViews/SFTK_Tot_View_${n}.listView-meta.xml`, `
<ListView xmlns="http://soap.sforce.com/2006/04/metadata">
    <fullName>SFTK_Tot_View_${n}</fullName>
    <columns>NAME</columns>
    <columns>${FIELD}</columns>
    <filterScope>Everything</filterScope>
    ${i % 2 ? `<filters>
        <field>${FIELD}</field>
        <operation>greaterThan</operation>
        <value>${i * 10}</value>
    </filters>` : ''}
    <label>SFTK Tot View ${n}</label>
</ListView>`));

// 3 field sets
N.slice(0, 3).forEach(n => put(`objects/${OBJ}/fieldSets/SFTK_Tot_FS_${n}.fieldSet-meta.xml`, `
<FieldSet xmlns="http://soap.sforce.com/2006/04/metadata">
    <fullName>SFTK_Tot_FS_${n}</fullName>
    <description>Admin Toolkit fixture: a field set that holds a PACKAGE field.</description>
    <displayedFields>
        <field>${FIELD}</field>
        <isFieldManaged>false</isFieldManaged>
        <isRequired>false</isRequired>
    </displayedFields>
    <label>SFTK Tot FS ${n}</label>
</FieldSet>`));

// 3 compact layouts
N.slice(0, 3).forEach(n => put(`objects/${OBJ}/compactLayouts/SFTK_Tot_CL_${n}.compactLayout-meta.xml`, `
<CompactLayout xmlns="http://soap.sforce.com/2006/04/metadata">
    <fullName>SFTK_Tot_CL_${n}</fullName>
    <fields>Name</fields>
    <fields>${FIELD}</fields>
    <label>SFTK Tot CL ${n}</label>
</CompactLayout>`));

// 3 page layouts
N.slice(0, 3).forEach(n => put(`layouts/${OBJ}-SFTK Tot Layout ${n}.layout-meta.xml`, `
<Layout xmlns="http://soap.sforce.com/2006/04/metadata">
    <layoutSections>
        <customLabel>false</customLabel>
        <detailHeading>false</detailHeading>
        <editHeading>true</editHeading>
        <label>Information</label>
        <layoutColumns>
            <layoutItems>
                <behavior>Required</behavior>
                <field>Name</field>
            </layoutItems>
            <layoutItems>
                <behavior>Edit</behavior>
                <field>${FIELD}</field>
            </layoutItems>
        </layoutColumns>
        <layoutColumns/>
        <style>TwoColumnsTopToBottom</style>
    </layoutSections>
</Layout>`));

// 4 record-triggered flows: a decision and an assignment read the field
N.slice(0, 4).forEach((n, i) => put(`flows/SFTK_Tot_Flow_${n}.flow-meta.xml`, `
<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
    <apiVersion>64.0</apiVersion>
    <description>Admin Toolkit fixture: record-triggered flow on a PACKAGE object that reads the package field ${FIELD} in a decision and an assignment. Changes nothing. Safe to delete.</description>
    <interviewLabel>SFTK Tot Flow ${n} {!$Flow.CurrentDateTime}</interviewLabel>
    <label>SFTK Tot Flow ${n}</label>
    <processMetadataValues><name>BuilderType</name><value><stringValue>LightningFlowBuilder</stringValue></value></processMetadataValues>
    <processMetadataValues><name>CanvasMode</name><value><stringValue>AUTO_LAYOUT_CANVAS</stringValue></value></processMetadataValues>
    <processMetadataValues><name>OriginBuilderType</name><value><stringValue>LightningFlowBuilder</stringValue></value></processMetadataValues>
    <processType>AutoLaunchedFlow</processType>
    <start><locationX>50</locationX><locationY>0</locationY><connector><targetReference>Is_Big</targetReference></connector><object>${OBJ}</object><recordTriggerType>CreateAndUpdate</recordTriggerType><triggerType>RecordAfterSave</triggerType></start>
    <decisions>
        <name>Is_Big</name><label>Is Big</label><locationX>176</locationX><locationY>134</locationY>
        <defaultConnectorLabel>Small</defaultConnectorLabel>
        <rules>
            <name>Big</name><conditionLogic>and</conditionLogic>
            <conditions><leftValueReference>$Record.${FIELD}</leftValueReference><operator>GreaterThan</operator><rightValue><numberValue>${(i + 1) * 100}.0</numberValue></rightValue></conditions>
            <connector><targetReference>Keep_Total</targetReference></connector>
            <label>Big</label>
        </rules>
    </decisions>
    <assignments>
        <name>Keep_Total</name><label>Keep Total</label><locationX>50</locationX><locationY>278</locationY>
        <assignmentItems><assignToReference>Kept</assignToReference><operator>Assign</operator><value><elementReference>$Record.${FIELD}</elementReference></value></assignmentItems>
    </assignments>
    <status>${i < 2 ? 'Active' : 'Draft'}</status>
    <variables><name>Kept</name><dataType>Number</dataType><isCollection>false</isCollection><isInput>false</isInput><isOutput>false</isOutput><scale>2</scale></variables>
</Flow>`));

console.log('total-app written: 6 validation rules, 4 formula fields, 6 list views, 3 field sets, 3 compact layouts, 3 page layouts, 4 flows = 29');
